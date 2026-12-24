// One chat turn with Genie, for the persona swarm (stress/SWARM.md). Keeps the conversation in a file so an
// agent can drive a multi-turn chat from a shell:
//
//   npx tsx stress/talk.mts --session s1 --profile '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":800}' "hi"
//   npx tsx stress/talk.mts --session s1 "yes, the second one"
//   npx tsx stress/talk.mts --session s1 --orders      # what is really in the database for this user
//
// Prints Genie's reply, then a compact trace: tool calls, blocked calls, preview total, orders placed, errors.
// Base URL: --base or GENIE_BASE (default http://127.0.0.1:3601). Never point this at the live site.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = (k: string) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);
const base = (opt("--base") ?? process.env.GENIE_BASE ?? "http://127.0.0.1:3601").replace(/\/+$/, "");
if (/vercel\.app|twiggy-genie/i.test(base)) throw new Error("talk.mts is for the local sandbox only");
const session = opt("--session") ?? "default";
const dir = path.join(process.cwd(), "stress", ".sandbox", "sessions");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${session.replace(/[^\w-]/g, "_")}.json`);
type State = { token: string; profile: unknown; history: { role: "user" | "assistant"; text: string }[] };
let state: State | null = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

const flags = new Set(["--session", "--profile", "--base"]);
const message = argv.filter((a, i) => !a.startsWith("--") && !flags.has(argv[i - 1])).join(" ").trim();

async function main() {
  if (!state) {
    const profile = JSON.parse(opt("--profile") ?? '{"diet":"veg","allergens":[],"city":"Bengaluru","budget":800}');
    const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
    if (!r.ok) throw new Error(`token: HTTP ${r.status} ${await r.text()}`);
    state = { token: (await r.json()).token, profile, history: [] };
    writeFileSync(file, JSON.stringify(state, null, 2));
  }
  if (argv.includes("--orders")) {
    const ids: number[] = [];
    for (const m of state.history) for (const x of m.text.matchAll(/__order:(\d+)/g)) ids.push(Number(x[1]));
    for (const id of [...new Set(ids)]) {
      const r = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${state.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "track_order", arguments: { order_id: id } } }),
      });
      const line = (await r.text()).split("\n").find((l) => l.startsWith("data:"));
      console.log(line ? JSON.parse(line.slice(5)).result?.content?.[0]?.text : "?");
    }
    if (!ids.length) console.log("no orders placed in this session");
    return;
  }
  if (!message) throw new Error("say something");
  state.history.push({ role: "user", text: message });
  const t = Date.now();
  const r = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { authorization: `Bearer ${state.token}`, "content-type": "application/json" },
    body: JSON.stringify({ messages: state.history.map((m) => ({ role: m.role, text: m.text.replace(/\s*__order:\d+/g, "") })) }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!r.ok) throw new Error(`chat: HTTP ${r.status} ${await r.text()}`);
  const events = (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const reply = events.filter((e) => e.type === "text").map((e) => e.text).join("").trim();
  const trace: string[] = [];
  for (const e of events) {
    if (e.type === "decision") trace.push(`decide: ${e.action} (${e.reason})`);
    if (e.type === "tool_call") trace.push(`call ${e.name} ${JSON.stringify(e.args)}`);
    if (e.type === "tool_result" && !e.ok) trace.push(`  -> error ${JSON.stringify(e.result).slice(0, 160)}`);
    if (e.type === "blocked") trace.push(`  BLOCKED ${e.name}: ${e.reason}`);
    if (e.type === "preview") trace.push(`preview: ${e.preview.restaurant?.name ?? ""} total ₹${e.preview.total} items ${JSON.stringify((e.preview.items ?? []).map((i: any) => `${i.quantity}x ${i.name} (${i.dish_id})`))} warnings ${JSON.stringify(e.preview.warnings ?? [])}`);
    if (e.type === "order") trace.push(`ORDER PLACED: #${e.order.order_id} total ₹${e.order.total}`);
    if (e.type === "error") trace.push(`ERROR: ${e.message}`);
    if (e.type === "done") trace.push(`done: model ${e.model}, ${e.tool_calls} tool calls, ${e.latency_ms} ms, stop ${e.stop}`);
  }
  const orders = events.filter((e) => e.type === "order").map((e) => ` __order:${e.order.order_id}`).join("");
  state.history.push({ role: "assistant", text: (reply || "(no reply)") + orders });
  writeFileSync(file, JSON.stringify(state, null, 2));
  console.log(`GENIE (${Date.now() - t} ms): ${reply || "(no reply)"}\n--- trace\n${trace.join("\n")}`);
}
main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
