// Minimal Gemini client: one streaming call per agent step, with retry and model fallback.
// Raw REST (no SDK) so every byte that goes to the model is visible here.

export interface Part {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
  thoughtSignature?: string;
  thought?: boolean;
}
export interface Content {
  role: "user" | "model";
  parts: Part[];
}
export interface ToolDecl {
  name: string;
  description: string;
  parametersJsonSchema: Record<string, unknown>;
}
export type LlmEvent =
  | { type: "text"; text: string }
  | { type: "done"; parts: Part[]; model: string; inputTokens: number; outputTokens: number };

export function models(): string[] {
  return (process.env.GEMINI_MODELS || "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash")
    .split(",").map((m) => m.trim()).filter(Boolean);
}

export class LlmUnavailable extends Error {}

// A model whose DAILY quota is used up is skipped until this time (per server instance), instead of
// being retried on every call.
const exhaustedUntil = new Map<string, number>();

// Optional spacing between model calls in this process (LLM_MIN_INTERVAL_MS), to stay under a free-tier
// requests-per-minute limit during eval runs. 0 (default) = no spacing.
let nextSlot = 0;
let pacedMs = 0;
/** Total time spent waiting for LLM_MIN_INTERVAL_MS spacing (the eval subtracts it from latency). */
export function pacingWaitMs(): number {
  return pacedMs;
}
async function waitForSlot() {
  const gap = Number(process.env.LLM_MIN_INTERVAL_MS ?? 0);
  if (!gap) return;
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + gap;
  if (at > now) {
    pacedMs += at - now;
    await new Promise((r) => setTimeout(r, at - now));
  }
}

/** Stream one model step. Yields text deltas, then one "done" with the full parts (incl. function calls). */
export async function* generate(opts: {
  system: string;
  contents: Content[];
  tools: ToolDecl[];
  forceTool?: string; // make the model call exactly this function (used for the ask-or-act decision)
  signal?: AbortSignal;
}): AsyncGenerator<LlmEvent> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new LlmUnavailable("GEMINI_API_KEY is not set");
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: opts.contents,
    tools: [{ functionDeclarations: opts.tools }],
    toolConfig: {
      functionCallingConfig: opts.forceTool ? { mode: "ANY", allowedFunctionNames: [opts.forceTool] } : { mode: "AUTO" },
    },
  });

  // Overload (429/5xx), network errors and stalled responses are common on shared model capacity: try each
  // model in turn, and keep going round with growing pauses until the retry budget is used up.
  const deadline = Date.now() + Number(process.env.LLM_RETRY_BUDGET_MS ?? 20000);
  const stallMs = Number(process.env.LLM_STALL_MS ?? 25000); // no bytes for this long = stalled
  let lastError = "";
  for (let round = 0; ; round++) {
    const usable = models().filter((m) => (exhaustedUntil.get(m) ?? 0) < Date.now());
    if (!usable.length) break;
    for (const model of usable) {
      let res: Response;
      await waitForSlot();
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      let timer = setTimeout(() => ctrl.abort(), stallMs);
      const kick = () => {
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), stallMs);
      };
      let yielded = false;
      try {
        try {
          res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
            { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body, signal: ctrl.signal },
          );
        } catch (e: any) {
          if (opts.signal?.aborted) throw e;
          lastError = `${model}: ${ctrl.signal.aborted ? `no response in ${stallMs / 1000}s` : (e?.message ?? e)}`;
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          lastError = `${model} HTTP ${res.status}`;
          const text = await res.text().catch(() => "");
          if (res.status === 429 && /PerDay/i.test(text)) exhaustedUntil.set(model, Date.now() + 60 * 60 * 1000);
          continue;
        }
        if (!res.ok || !res.body) throw new Error(`Gemini ${model} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
        try {
          for await (const ev of readStream(res.body, model, kick)) {
            if (ev.type === "text") yielded = true;
            yield ev;
          }
        } catch (e: any) {
          // A stream that stalls before any text was shown can be retried on the next model; after text
          // has been shown it can't (the user would see it twice).
          if (opts.signal?.aborted || yielded || !ctrl.signal.aborted) throw e;
          lastError = `${model}: stalled for ${stallMs / 1000}s`;
          continue;
        }
        return;
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
      }
    }
    const pause = Math.min(1000 * 2 ** round, 8000);
    if (Date.now() + pause > deadline) break;
    await new Promise((r) => setTimeout(r, pause));
  }
  throw new LlmUnavailable(`All models busy (${lastError}). Please try again in a minute.`);
}

async function* readStream(stream: ReadableStream<Uint8Array>, model: string, onBytes: () => void): AsyncGenerator<LlmEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parts: Part[] = [];
  let buffer = "";
  let inputTokens = 0;
  let outputTokens = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onBytes();
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const chunk = JSON.parse(line.slice(5));
      for (const p of (chunk.candidates?.[0]?.content?.parts ?? []) as Part[]) {
        if (p.thought) continue; // thinking summaries are not shown
        const last = parts[parts.length - 1];
        if (p.text != null && !p.functionCall) {
          if (p.text) yield { type: "text", text: p.text };
          // Merge consecutive text parts, but keep a part that carries a thought signature separate.
          if (last && last.text != null && !last.functionCall && !p.thoughtSignature && !last.thoughtSignature) last.text += p.text;
          else parts.push({ ...p });
        } else {
          parts.push(p); // function calls arrive whole, with their thoughtSignature (must be sent back unchanged)
        }
      }
      const u = chunk.usageMetadata;
      if (u) {
        inputTokens = u.promptTokenCount ?? inputTokens;
        outputTokens = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) || outputTokens;
      }
    }
  }
  yield { type: "done", parts, model, inputTokens, outputTokens };
}

/** Estimated USD cost from token counts. Prices come from env so the eval report states what it assumed. */
export function costUsd(inputTokens: number, outputTokens: number): number {
  const pin = Number(process.env.PRICE_INPUT_PER_M ?? "0.10");
  const pout = Number(process.env.PRICE_OUTPUT_PER_M ?? "0.40");
  return (inputTokens * pin + outputTokens * pout) / 1e6;
}
