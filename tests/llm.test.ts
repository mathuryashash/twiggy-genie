// The model client: failure handling (stalls, used-up quotas, no credit) and the fallback to
// OpenAI-format providers (Vercel AI Gateway, Requesty, NVIDIA), including the message translation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOREIGN_CALL_SIGNATURE, generate, geminiBody, models, openAiBody } from "@/lib/llm";

const saved = { ...process.env };
beforeEach(() => {
  process.env.GEMINI_API_KEY = "test-key";
  process.env.LLM_STALL_MS = "200";
  process.env.LLM_MIN_INTERVAL_MS = "0";
  process.env.LLM_FALLBACK_MODELS = ""; // each test sets its own chain
  delete process.env.LLM_MODELS;
  vi.spyOn(console, "warn").mockImplementation(() => {}); // failed attempts are logged
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.env = { ...saved };
});

const ok = (text: string) =>
  new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`, { status: 200 });

const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join(""), { status: 200 });

const tool = { name: "search_restaurants", description: "Search", parametersJsonSchema: { type: "object", properties: { query: { type: "string" } } } };

async function run(tools: any[] = []) {
  const events: any[] = [];
  for await (const e of generate({ system: "s", contents: [{ role: "user", parts: [{ text: "hi" }] }], tools })) events.push(e);
  return events;
}

describe("model client", () => {
  it("moves to the next model when a response stalls before any text", async () => {
    process.env.GEMINI_MODELS = "stall-a,stall-b";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push(url.match(/models\/([\w-]+):/)![1]);
      if (calls.length === 1) {
        // Headers arrive, then no bytes until the client gives up.
        const body = new ReadableStream({
          start(c) {
            init.signal.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          },
        });
        return new Response(body, { status: 200 });
      }
      return ok("hello");
    });
    const events = await run();
    expect(calls).toEqual(["stall-a", "stall-b"]);
    expect(events.at(-1)).toMatchObject({ type: "done", model: "stall-b" });
  });

  it("gives up early on a Gemini model that never starts, but not on one that pauses or on a slow fallback", async () => {
    process.env.LLM_STALL_MS = "1000";
    process.env.LLM_FIRST_BYTE_MS = "100";
    process.env.GEMINI_MODELS = "silent-a,slow-b";
    const calls: string[] = [];
    const later = (ms: number, res: () => Response, signal: AbortSignal) => new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(res()), ms);
      signal.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")); });
    });
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push(url.match(/models\/([\w-]+):/)?.[1] ?? "fallback");
      if (calls.at(-1) === "silent-a") return later(5000, () => ok("too late"), init.signal);
      if (calls.at(-1) === "fallback") return later(300, () => sse([{ choices: [{ delta: { content: "hi" } }] }, "[DONE]"]), init.signal);
      // answers at once, then pauses for longer than the first-byte limit
      return new Response(new ReadableStream({
        start(c) {
          setTimeout(() => {
            c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hello" }] } }] })}\n\n`));
            c.close();
          }, 300);
        },
      }), { status: 200 });
    });
    const t = Date.now();
    expect((await run()).at(-1)).toMatchObject({ type: "done", model: "slow-b" });
    expect(calls).toEqual(["silent-a", "slow-b"]);
    expect(Date.now() - t).toBeLessThan(900); // 100 ms on silent-a + 300 ms, not 1000 + 300

    process.env.AI_GATEWAY_API_KEY = "k";
    process.env.LLM_MODELS = "gateway:slow/fallback";
    expect((await run()).at(-1)).toMatchObject({ type: "done", model: "gateway:slow/fallback" });
  });

  it("puts a model that just stalled at the back of the line for the next calls", async () => {
    process.env.GEMINI_MODELS = "cool-a,cool-b";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push(url.match(/models\/([\w-]+):/)![1]);
      if (calls.length === 1) {
        const body = new ReadableStream({
          start(c) {
            init.signal.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          },
        });
        return new Response(body, { status: 200 });
      }
      return ok("hello");
    });
    await run(); // cool-a stalls, cool-b answers
    await run(); // cool-a is cooling down: cool-b goes first
    expect(calls).toEqual(["cool-a", "cool-b", "cool-b"]);
  });

  it("skips a model whose daily quota is used up instead of retrying it every call", async () => {
    process.env.GEMINI_MODELS = "quota-a,quota-b";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const m = url.match(/models\/([\w-]+):/)![1];
      calls.push(m);
      if (m === "quota-a") return new Response('{"error":{"details":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}}', { status: 429 });
      return ok("hi");
    });
    await run();
    await run();
    expect(calls).toEqual(["quota-a", "quota-b", "quota-b"]);
  });

  it("only uses providers that have credentials", () => {
    process.env.LLM_MODELS = "gemini-x,requesty:a/b,nvidia:c/d";
    process.env.REQUESTY_API_KEY = "k";
    delete process.env.NVIDIA_API_KEY;
    expect(models()).toEqual(["gemini-x", "requesty:a/b"]);
  });

  it("falls back to an OpenAI-format provider and turns its streamed tool call into a function call", async () => {
    process.env.GEMINI_MODELS = "busy-gemini";
    process.env.LLM_FALLBACK_MODELS = "requesty:x/model";
    process.env.REQUESTY_API_KEY = "rk";
    const seen: { url: string; auth?: string; body?: any }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
      if (url.includes("generativelanguage")) return new Response("overloaded", { status: 503 });
      return sse([
        { choices: [{ delta: { role: "assistant", content: "Looking" } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", type: "function", function: { name: "search_restaurants", arguments: '{"query":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"dosa"}' } }] } }] },
        { choices: [], usage: { prompt_tokens: 120, completion_tokens: 9 } },
        "[DONE]",
      ]);
    });
    const events = await run([tool]);
    expect(seen.map((s) => (s.url.includes("router.requesty.ai") ? "requesty" : "gemini"))).toEqual(["gemini", "requesty"]);
    expect(seen[1].auth).toBe("Bearer rk");
    expect(seen[1].body).toMatchObject({ model: "x/model", tool_choice: "auto", stream: true });
    expect(seen[1].body.tools[0].function.name).toBe("search_restaurants");
    expect(events[0]).toEqual({ type: "text", text: "Looking" });
    expect(events.at(-1)).toEqual({
      type: "done",
      model: "requesty:x/model",
      parts: [{ text: "Looking" }, { functionCall: { name: "search_restaurants", args: { query: "dosa" }, id: "call_9" } }],
      inputTokens: 120,
      outputTokens: 9,
    });
  });

  it("asks the next model when one answers with nothing at all", async () => {
    process.env.LLM_MODELS = "requesty:silent,requesty:talks";
    process.env.REQUESTY_API_KEY = "rk";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: any) => {
      const m = JSON.parse(init.body).model;
      calls.push(m);
      if (m === "silent") return sse([{ choices: [{ delta: { role: "assistant" }, finish_reason: "stop" }] }, "[DONE]"]);
      return sse([{ choices: [{ delta: { content: "Here you go." } }] }, "[DONE]"]);
    });
    const events = await run();
    expect(calls).toEqual(["silent", "talks"]);
    expect(events.at(-1)).toMatchObject({ type: "done", model: "requesty:talks", parts: [{ text: "Here you go." }] });
  });

  it("skips a provider that says it has no credit (402) on later calls", async () => {
    process.env.LLM_MODELS = "requesty:broke,requesty:fine";
    process.env.REQUESTY_API_KEY = "rk";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: any) => {
      const m = JSON.parse(init.body).model;
      calls.push(m);
      if (m === "broke") return new Response('{"error":"insufficient credits"}', { status: 402 });
      return sse([{ choices: [{ delta: { content: "ok" } }] }, "[DONE]"]);
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await run();
    await run();
    expect(calls).toEqual(["broke", "fine", "fine"]);
  });
});

describe("message translation", () => {
  it("turns Genie's Gemini-format turn into OpenAI messages, pairing each tool result with its call", () => {
    const body = openAiBody("m", {
      system: "be Genie",
      tools: [tool],
      forceTool: "decide",
      contents: [
        { role: "user", parts: [{ text: "a dosa" }] },
        { role: "model", parts: [{ text: "Searching." }, { functionCall: { name: "search_restaurants", args: { query: "dosa" } } }] },
        { role: "user", parts: [{ functionResponse: { name: "search_restaurants", response: { results: [] } } }] },
      ],
    });
    expect(body.messages).toEqual([
      { role: "system", content: "be Genie" },
      { role: "user", content: "a dosa" },
      { role: "assistant", content: "Searching.", tool_calls: [{ id: "call_1", type: "function", function: { name: "search_restaurants", arguments: '{"query":"dosa"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: '{"results":[]}' },
    ]);
    expect(body.tool_choice).toEqual({ type: "function", function: { name: "decide" } });
  });

  it("gives Gemini a placeholder signature only for function calls another provider made", () => {
    const fromGemini = { role: "model" as const, parts: [{ functionCall: { name: "view_cart" }, thoughtSignature: "real" }] };
    const fromOther = { role: "model" as const, parts: [{ functionCall: { name: "a", id: "call_1" } }, { functionCall: { name: "b", id: "call_2" } }] };
    const body = geminiBody({ system: "s", tools: [], contents: [fromGemini, fromOther] });
    expect(body.contents[0]).toBe(fromGemini);
    expect(body.contents[1].parts[0].thoughtSignature).toBe(FOREIGN_CALL_SIGNATURE);
    expect(body.contents[1].parts[1].thoughtSignature).toBeUndefined();
  });
});
