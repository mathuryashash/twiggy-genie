// Model client: one streaming call per agent step, with retry and fallback across a chain of models.
// Genie's messages use Gemini's format (Content / Part). Gemini is called directly; the fallbacks (Vercel AI
// Gateway, Requesty, NVIDIA) speak the OpenAI chat-completions format and are translated here.
// Raw REST (no SDK) so every byte that goes to a model is visible in this file.
import { getVercelOidcToken } from "@vercel/oidc";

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

// ---- the model chain ----------------------------------------------------------------------------
// LLM_MODELS overrides everything: a comma list of "provider:model" ("gemini:" may be left out).
// Otherwise: GEMINI_MODELS (free Gemini API, each model has its own daily quota), then LLM_FALLBACK_MODELS.
// Entries whose provider has no credentials are skipped.

type Provider = "gemini" | "gateway" | "requesty" | "nvidia" | "compat";
interface ChainEntry {
  id: string; // what logs and the eval report show
  provider: Provider;
  model: string;
}

const OPENAI_COMPATIBLE: Record<Exclude<Provider, "gemini">, { base: string; keyEnv: string }> = {
  gateway: { base: "https://ai-gateway.vercel.sh/v1", keyEnv: "AI_GATEWAY_API_KEY" }, // or the Vercel OIDC token
  requesty: { base: "https://router.requesty.ai/v1", keyEnv: "REQUESTY_API_KEY" },
  nvidia: { base: "https://integrate.api.nvidia.com/v1", keyEnv: "NVIDIA_API_KEY" },
  // Any OpenAI-compatible endpoint (llama.cpp, vLLM, the stress test's mock model): base URL from
  // COMPAT_LLM_BASE_URL, key optional.
  compat: { base: "", keyEnv: "COMPAT_LLM_API_KEY" },
};

const DEFAULT_GEMINI = "gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3-flash-preview,gemini-3.1-flash-lite-preview";
const DEFAULT_FALLBACKS =
  "gateway:openai/gpt-oss-120b,requesty:google/gemma-4-31b-it,requesty:nvidia/nemotron-3-ultra-550b-a55b,gateway:google/gemini-2.5-flash-lite";

function parseEntry(s: string): ChainEntry {
  const m = s.match(/^(gemini|gateway|requesty|nvidia|compat):(.+)$/);
  if (!m || m[1] === "gemini") {
    const model = m ? m[2] : s;
    return { id: model, provider: "gemini", model };
  }
  return { id: s, provider: m[1] as Provider, model: m[2] };
}

function hasCredentials(p: Provider): boolean {
  if (p === "gemini") return !!process.env.GEMINI_API_KEY;
  if (p === "gateway") return !!(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);
  if (p === "compat") return !!process.env.COMPAT_LLM_BASE_URL;
  return !!process.env[OPENAI_COMPATIBLE[p].keyEnv];
}

export function chain(): ChainEntry[] {
  const raw = process.env.LLM_MODELS ||
    [process.env.GEMINI_MODELS || DEFAULT_GEMINI, process.env.LLM_FALLBACK_MODELS ?? DEFAULT_FALLBACKS].join(",");
  return raw.split(",").map((s) => s.trim()).filter(Boolean).map(parseEntry).filter((e) => hasCredentials(e.provider));
}

/** The usable chain as display ids, e.g. ["gemini-3.1-flash-lite", "gateway:openai/gpt-oss-120b"]. */
export function models(): string[] {
  return chain().map((e) => e.id);
}

export class LlmUnavailable extends Error {}

// A model whose daily quota or credit is used up (or that is gone) is skipped until this time, per server
// instance, instead of being retried on every call.
const exhaustedUntil = new Map<string, number>();
const SKIP_MS = 60 * 60 * 1000;

// A model that just stalled, failed (5xx, rate limit, network) or answered with nothing goes to the back of
// the line for a minute, so the next steps of the same turn, and other users' turns, don't each wait out the
// same failure. It is still tried if everything ahead of it fails. (The stress test found a stalling primary
// cost every step 4 s: chat p95 18.6 s.)
const coolingUntil = new Map<string, number>();
const cool = (id: string) => coolingUntil.set(id, Date.now() + Number(process.env.LLM_COOLDOWN_MS ?? 60_000));
const isCooling = (id: string) => (coolingUntil.get(id) ?? 0) > Date.now();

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

interface GenerateOpts {
  system: string;
  contents: Content[];
  tools: ToolDecl[];
  forceTool?: string; // make the model call exactly this function (used for the ask-or-act decision)
  signal?: AbortSignal;
}

/** Stream one model step. Yields text deltas, then one "done" with the full parts (incl. function calls). */
export async function* generate(opts: GenerateOpts): AsyncGenerator<LlmEvent> {
  const entries = chain();
  if (!entries.length) throw new LlmUnavailable("No model is configured (set GEMINI_API_KEY or a fallback provider).");

  // Overload (429/5xx), network errors and stalled responses are common on shared model capacity: try each
  // model in turn, and keep going round with growing pauses until the retry budget is used up. A 4xx that is
  // about this request (bad request) skips that model for the rest of this call only.
  const deadline = Date.now() + Number(process.env.LLM_RETRY_BUDGET_MS ?? 20000);
  const stallMs = Number(process.env.LLM_STALL_MS ?? 15000); // no bytes for this long = stalled
  // Gemini starts answering in 0.6-3.4 s or, on the free tier, now and then not at all: don't wait 15 s to find out.
  // The fallback providers are slower to start and keep the full wait.
  const firstByteMs = Math.min(stallMs, Number(process.env.LLM_FIRST_BYTE_MS ?? 6000));
  const skipThisCall = new Set<string>();
  let lastError = "";
  let lastEmpty: LlmEvent | null = null;
  let attemptStart = Date.now();
  // Every failed attempt is logged (model, reason, time spent) so slow turns can be explained from the logs.
  const note = (msg: string) => {
    console.warn(`[llm] ${msg} after ${Date.now() - attemptStart} ms`);
    return msg;
  };
  for (let round = 0; ; round++) {
    const usable = entries
      .filter((e) => (exhaustedUntil.get(e.id) ?? 0) < Date.now() && !skipThisCall.has(e.id))
      .sort((a, b) => Number(isCooling(a.id)) - Number(isCooling(b.id))); // stable: healthy models keep their order
    if (!usable.length) break;
    for (const entry of usable) {
      attemptStart = Date.now();
      let req: { url: string; init: RequestInit };
      try {
        req = await buildRequest(entry, opts);
      } catch (e: any) {
        lastError = note(`${entry.id}: ${e?.message ?? e}`);
        skipThisCall.add(entry.id);
        continue;
      }
      await waitForSlot();
      attemptStart = Date.now();
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      const startMs = entry.provider === "gemini" ? firstByteMs : stallMs;
      let timer = setTimeout(() => ctrl.abort(), startMs);
      const kick = () => {
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), stallMs);
      };
      let yielded = false;
      try {
        let res: Response;
        try {
          res = await fetch(req.url, { ...req.init, signal: ctrl.signal });
          kick(); // it is answering: from here on only a pause of stallMs counts as stalled
        } catch (e: any) {
          if (opts.signal?.aborted) throw e;
          lastError = note(`${entry.id}: ${ctrl.signal.aborted ? `no response in ${startMs / 1000}s` : (e?.message ?? e)}`);
          cool(entry.id);
          continue;
        }
        if (!res.ok || !res.body) {
          const text = await res.text().catch(() => "");
          lastError = note(`${entry.id} HTTP ${res.status} ${text.replace(/\s+/g, " ").slice(0, 160)}`);
          if (res.status === 429 && entry.provider === "gemini" && /PerDay/i.test(text)) {
            exhaustedUntil.set(entry.id, Date.now() + SKIP_MS); // daily free quota used up
          } else if ([401, 402, 403, 404].includes(res.status)) {
            // bad key, no credit left, model not in this plan, or model retired
            exhaustedUntil.set(entry.id, Date.now() + SKIP_MS);
          } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            skipThisCall.add(entry.id);
          } else {
            cool(entry.id); // 429 (per-minute) or 5xx: overloaded right now
          }
          continue;
        }
        const events = entry.provider === "gemini"
          ? geminiEvents(sseData(res.body, kick), entry.id)
          : openAiEvents(sseData(res.body, kick), entry.id);
        let empty: LlmEvent | null = null;
        try {
          for await (const ev of events) {
            if (ev.type === "text") {
              yielded = true;
              yield ev;
            } else if (!yielded && !ev.parts.some((p) => p.functionCall || p.text?.trim())) {
              empty = ev; // nothing at all came back: some models do this now and then; ask the next one
            } else {
              yield ev;
            }
          }
        } catch (e: any) {
          // A stream that stalls or breaks before any text was shown can be retried on the next model; after
          // text has been shown it can't (the user would see it twice).
          if (opts.signal?.aborted || yielded) throw e;
          lastError = note(`${entry.id}: ${ctrl.signal.aborted ? `stalled for ${stallMs / 1000}s` : (e?.message ?? e)}`);
          cool(entry.id);
          continue;
        }
        if (empty) {
          lastEmpty = empty;
          lastError = note(`${entry.id}: empty response`);
          skipThisCall.add(entry.id);
          cool(entry.id);
          continue;
        }
        coolingUntil.delete(entry.id);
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
  if (lastEmpty) {
    yield lastEmpty; // every model answered with nothing: let the agent handle an empty answer
    return;
  }
  throw new LlmUnavailable(`All models busy (${lastError}). Please try again in a minute.`);
}

// ---- requests --------------------------------------------------------------------------------------

async function buildRequest(entry: ChainEntry, opts: GenerateOpts): Promise<{ url: string; init: RequestInit }> {
  if (entry.provider === "gemini") {
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${entry.model}:streamGenerateContent?alt=sse`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
        body: JSON.stringify(geminiBody(opts)),
      },
    };
  }
  const { keyEnv } = OPENAI_COMPATIBLE[entry.provider];
  const base = entry.provider === "compat" ? process.env.COMPAT_LLM_BASE_URL!.replace(/\/+$/, "") : OPENAI_COMPATIBLE[entry.provider].base;
  // On Vercel the AI Gateway accepts the deployment's own OIDC token, so no gateway key has to be stored.
  const key = process.env[keyEnv] || (entry.provider === "gateway" ? await getVercelOidcToken() : "");
  if (!key && entry.provider !== "compat") throw new Error(`no credentials (${keyEnv})`);
  return {
    url: `${base}/chat/completions`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(openAiBody(entry.model, opts)),
    },
  };
}

// Gemini 3 checks the "thought signature" on function calls it made earlier in the turn. A call that came
// from another provider (after a fallback) has none, so it gets Google's documented placeholder.
export const FOREIGN_CALL_SIGNATURE = "skip_thought_signature_validator";

export function geminiBody(opts: GenerateOpts) {
  const contents = opts.contents.map((c) => {
    if (c.role !== "model" || c.parts.some((p) => p.thoughtSignature)) return c;
    const first = c.parts.findIndex((p) => p.functionCall);
    if (first < 0) return c;
    return { ...c, parts: c.parts.map((p, i) => (i === first ? { ...p, thoughtSignature: FOREIGN_CALL_SIGNATURE } : p)) };
  });
  return {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents,
    tools: [{ functionDeclarations: opts.tools }],
    toolConfig: {
      functionCallingConfig: opts.forceTool ? { mode: "ANY", allowedFunctionNames: [opts.forceTool] } : { mode: "AUTO" },
    },
  };
}

/** Gemini-format conversation -> OpenAI chat-completions request. */
export function openAiBody(model: string, opts: GenerateOpts) {
  const messages: any[] = [{ role: "system", content: opts.system }];
  let pending: { id: string; name: string }[] = [];
  let n = 0;
  for (const c of opts.contents) {
    const text = c.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("");
    if (c.role === "model") {
      const calls = c.parts.filter((p) => p.functionCall).map((p) => ({
        id: p.functionCall!.id || `call_${++n}`,
        type: "function",
        function: { name: p.functionCall!.name, arguments: JSON.stringify(p.functionCall!.args ?? {}) },
      }));
      pending = calls.map((t) => ({ id: t.id, name: t.function.name }));
      if (calls.length) messages.push({ role: "assistant", content: text || null, tool_calls: calls });
      else if (text) messages.push({ role: "assistant", content: text });
      continue;
    }
    for (const p of c.parts) {
      if (!p.functionResponse) continue;
      const r = p.functionResponse;
      const i = pending.findIndex((x) => (r.id ? x.id === r.id : x.name === r.name));
      const id = i >= 0 ? pending.splice(i, 1)[0].id : (r.id ?? `call_${++n}`);
      messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify(r.response) });
    }
    if (text) messages.push({ role: "user", content: text });
  }
  return {
    model,
    messages,
    ...(opts.tools.length
      ? {
          tools: opts.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parametersJsonSchema } })),
          tool_choice: opts.forceTool ? { type: "function", function: { name: opts.forceTool } } : "auto",
        }
      : {}),
    stream: true,
    stream_options: { include_usage: true },
  };
}

// ---- responses -------------------------------------------------------------------------------------

/** The `data:` payloads of a server-sent-events stream. Calls onBytes on every chunk (stall detection). */
async function* sseData(stream: ReadableStream<Uint8Array>, onBytes: () => void): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onBytes();
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buffer.trim().startsWith("data:")) yield buffer.trim().slice(5).trim();
}

async function* geminiEvents(data: AsyncGenerator<string>, model: string): AsyncGenerator<LlmEvent> {
  const parts: Part[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  for await (const payload of data) {
    const chunk = JSON.parse(payload);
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
  yield { type: "done", parts, model, inputTokens, outputTokens };
}

async function* openAiEvents(data: AsyncGenerator<string>, model: string): AsyncGenerator<LlmEvent> {
  let text = "";
  const calls: { id?: string; name: string; args: string }[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  for await (const payload of data) {
    if (payload === "[DONE]") break;
    const chunk = JSON.parse(payload);
    if (chunk.error) throw new Error(`stream error: ${JSON.stringify(chunk.error).slice(0, 200)}`);
    const delta = chunk.choices?.[0]?.delta ?? {};
    if (typeof delta.content === "string" && delta.content) {
      text += delta.content;
      yield { type: "text", text: delta.content };
    }
    for (const t of delta.tool_calls ?? []) {
      const i = t.index ?? calls.length;
      calls[i] ??= { name: "", args: "" };
      if (t.id) calls[i].id = t.id;
      if (t.function?.name) calls[i].name += t.function.name;
      if (t.function?.arguments) calls[i].args += t.function.arguments;
    }
    if (chunk.usage) {
      inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
      outputTokens = chunk.usage.completion_tokens ?? outputTokens;
    }
  }
  const parts: Part[] = text ? [{ text }] : [];
  for (const c of calls.filter(Boolean)) {
    let args: Record<string, unknown> = {};
    try {
      args = c.args.trim() ? JSON.parse(c.args) : {};
    } catch {
      args = {}; // the tool's own input validation then tells the model what was wrong
    }
    parts.push({ functionCall: { name: c.name, args, ...(c.id ? { id: c.id } : {}) } });
  }
  yield { type: "done", parts, model, inputTokens, outputTokens };
}

/** Estimated USD cost from token counts. Prices come from env so the eval report states what it assumed. */
export function costUsd(inputTokens: number, outputTokens: number): number {
  const pin = Number(process.env.PRICE_INPUT_PER_M ?? "0.10");
  const pout = Number(process.env.PRICE_OUTPUT_PER_M ?? "0.40");
  return (inputTokens * pin + outputTokens * pout) / 1e6;
}
