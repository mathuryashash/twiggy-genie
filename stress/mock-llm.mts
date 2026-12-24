// Fake model for load tests: an OpenAI-compatible /v1/chat/completions server that plays Genie's
// side of an ordering conversation deterministically, so the stress test exercises the real agent,
// guards, MCP server and database without spending any model quota.
//
//   npx tsx stress/mock-llm.mts --port 4010
//
// Policy, per request (reads the conversation the way a model would):
//   forced "decide" tool            -> decide {action: "act"}
//   user said yes, nothing done yet -> place_order with the last preview's confirmation id
//   new request, nothing done yet   -> search_restaurants {query: <the user's words>}
//   after a search                  -> add_to_cart (first dish id it hasn't tried yet, replace_cart)
//   after a successful add          -> preview_order
//   after a preview                 -> "… Total ₹X … Shall I place this order?"
//   anything else                   -> a short text answer
//
// Failure modes per model name, changeable at runtime (POST /control {"model": "...", "mode": "..."}):
//   good | slow:<ms> | 503 | 429 | stall | empty | flaky:<0..1> (that share of calls answer 503)
import http from "node:http";

const port = Number(process.argv[process.argv.indexOf("--port") + 1] || 4010);
const baseLatency = Number(process.env.MOCK_LATENCY_MS ?? 120); // per call, like a fast hosted model
const modes = new Map<string, string>(); // model name -> mode
const stats = { calls: 0, byMode: {} as Record<string, number> };

type Msg = { role: string; content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[]; tool_call_id?: string };

function decide(body: any): { text?: string; call?: { name: string; args: Record<string, unknown> } } {
  const messages: Msg[] = body.messages ?? [];
  const forced = body.tool_choice?.function?.name;
  if (forced === "decide") return { call: { name: "decide", args: { action: "act", reason: "mock model: clear enough" } } };

  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user" && messages[i].content) { lastUser = i; break; }
  const userText = String(messages[lastUser]?.content ?? "");
  const turn = messages.slice(lastUser + 1);
  // tool calls made this turn, with their results
  const names = new Map<string, string>();
  for (const m of turn) for (const t of m.tool_calls ?? []) names.set(t.id, t.function.name);
  const results = turn.filter((m) => m.role === "tool").map((m) => ({ name: names.get(m.tool_call_id ?? "") ?? "?", content: String(m.content ?? "") }));
  const last = results.at(-1);
  const failed = (c: string) => /"error"/.test(c);

  const yes = /^(yes|haan|ok|okay|sure|go ahead|place it|confirm)\b/i.test(userText.trim());
  if (yes) {
    if (!results.length) {
      // Genie puts the pending preview in the system prompt ("PREVIEW ALREADY SHOWN TO THE USER: confirmation_id cnf_…")
      const system = messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
      let id = system.match(/PREVIEW ALREADY SHOWN TO THE USER: confirmation_id (cnf_[\w-]+)/)?.[1];
      for (const m of messages) if (m.role === "tool") id = String(m.content ?? "").match(/"confirmation_id":"(cnf_[^"]+)"/)?.[1] ?? id;
      if (id) return { call: { name: "place_order", args: { confirmation_id: id, acknowledge_warnings: true } } };
      return { text: "I don't have an order to place yet. What would you like?" };
    }
    if (last?.name === "place_order" && !failed(last.content)) {
      const oid = last.content.match(/"order_id":(\d+)/)?.[1];
      return { text: `Done! Your order ${oid} is placed.` };
    }
    return { text: "I couldn't place that order. Shall I show the preview again?" };
  }

  if (!results.length) return { call: { name: "search_restaurants", args: { query: userText.replace(/please|i want|get me|order/gi, "").trim().slice(0, 60) } } };
  if (last?.name === "preview_order" && !failed(last.content)) {
    const total = last.content.match(/"total":(\d+)/)?.[1];
    return { text: `Here is your order. Total ₹${total}. Shall I place this order?` };
  }
  if ((last?.name === "add_to_cart" || last?.name === "update_cart_item") && !failed(last.content)) return { call: { name: "preview_order", args: {} } };
  // after a search, or after an add that failed: try the next dish id we haven't tried
  const tried = new Set<string>();
  for (const m of turn) for (const t of m.tool_calls ?? []) if (t.function.name === "add_to_cart") tried.add(JSON.parse(t.function.arguments || "{}").dish_id);
  const searchOut = results.filter((r) => r.name === "search_restaurants" || r.name === "get_menu").map((r) => r.content).join(" ");
  const ids = [...searchOut.matchAll(/"dish_id":"(D\d+)"/g)].map((m) => m[1]).filter((d) => !tried.has(d));
  if (ids.length && tried.size < 3) return { call: { name: "add_to_cart", args: { dish_id: ids[0], quantity: 1, replace_cart: true } } };
  return { text: "Sorry, I couldn't find a good match. Could you name a dish or cuisine?" };
}

function sse(res: http.ServerResponse, chunks: unknown[]) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const c of chunks) res.write(`data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`);
  res.end();
}

const server = http.createServer(async (req, res) => {
  const raw = await new Promise<string>((resolve) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => resolve(b));
  });
  if (req.url?.startsWith("/control")) {
    if (req.method === "POST") {
      const { model, mode } = JSON.parse(raw || "{}");
      if (model) mode === "good" ? modes.delete(model) : modes.set(model, mode);
    }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ modes: Object.fromEntries(modes), stats }));
  }
  if (!req.url?.endsWith("/chat/completions")) {
    res.writeHead(404);
    return res.end();
  }
  const body = JSON.parse(raw || "{}");
  const model = String(body.model ?? "");
  let mode = modes.get(model) ?? "good";
  if (mode.startsWith("flaky:")) mode = Math.random() < Number(mode.slice(6)) ? "503" : "good";
  stats.calls++;
  stats.byMode[mode] = (stats.byMode[mode] ?? 0) + 1;

  if (mode === "503" || mode === "429") {
    res.writeHead(Number(mode), { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: `mock ${mode}` } }));
  }
  if (mode === "stall") {
    res.writeHead(200, { "content-type": "text/event-stream" }); // headers, then nothing until the client gives up
    req.on("close", () => res.end());
    return;
  }
  const wait = mode.startsWith("slow:") ? Number(mode.slice(5)) : baseLatency;
  await new Promise((r) => setTimeout(r, wait));
  if (mode === "empty") return sse(res, [{ choices: [{ delta: { role: "assistant" }, finish_reason: "stop" }] }, "[DONE]"]);

  const d = decide(body);
  const usage = { choices: [], usage: { prompt_tokens: Math.round(raw.length / 4), completion_tokens: 20 } };
  if (d.call) {
    const call = { index: 0, id: `call_${Math.random().toString(36).slice(2, 10)}`, type: "function", function: { name: d.call.name, arguments: JSON.stringify(d.call.args) } };
    return sse(res, [{ choices: [{ delta: { role: "assistant", tool_calls: [call] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }, usage, "[DONE]"]);
  }
  sse(res, [{ choices: [{ delta: { role: "assistant", content: d.text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, usage, "[DONE]"]);
});
server.keepAliveTimeout = 30_000;
server.listen(port, "127.0.0.1", () => console.log(`mock model on http://127.0.0.1:${port}/v1`));
