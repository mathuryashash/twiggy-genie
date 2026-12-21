// The model client's failure handling: stalled responses and used-up daily quotas move on to the next model.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generate } from "@/lib/llm";

const saved = { ...process.env };
beforeEach(() => {
  process.env.GEMINI_API_KEY = "test-key";
  process.env.LLM_STALL_MS = "200";
  process.env.LLM_MIN_INTERVAL_MS = "0";
});
afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...saved };
});

const ok = (text: string) =>
  new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`, { status: 200 });

async function run() {
  const events: any[] = [];
  for await (const e of generate({ system: "s", contents: [{ role: "user", parts: [{ text: "hi" }] }], tools: [] })) events.push(e);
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
});
