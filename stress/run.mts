// Stress and failure test in a local sandbox (never against the live site):
//   real Postgres (fresh cluster) <- TCP proxy (latency / cuts) <- N `next start` instances <- this load generator
//   Genie's model is a local fake (stress/mock-llm.mts), so no model quota is used.
//
//   npm run stress                # full run, ~9 minutes
//   npm run stress -- --quick     # shorter phases, ~3 minutes
//   options: --instances 4  --no-build  --keep (leave the sandbox running)
//
// Phases: cold start of all instances on an empty database -> ramp 25/100/250 users through the judges' flow ->
// race storm (parallel cart edits, double place, double cancel) -> Genie chat load -> failure timeline under load
// (model errors, stalls, empty answers, all models down, slow DB, dropped DB connections, Postgres restart,
// instance killed and cold-started) -> safety invariants checked in the database.
// Results: stress/results/run-<stamp>.{json,md}
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { checkInvariants } from "./invariants.mts";

// ---------------------------------------------------------------- settings
const argv = process.argv.slice(2);
const has = (k: string) => argv.includes(k);
const opt = (k: string, d: string) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const QUICK = has("--quick");
const S = QUICK ? 0.3 : 1; // time scale
const INSTANCES = Number(opt("--instances", "4"));
const ROOT = process.cwd();
const SANDBOX = path.join(ROOT, "stress", ".sandbox");
const PGDATA = path.join(SANDBOX, "pgdata");
const PG_BIN = process.env.PG_BIN ?? (process.platform === "win32" ? "C:/Program Files/PostgreSQL/18/bin" : "");
const pgbin = (n: string) => (PG_BIN ? path.join(PG_BIN, n + (process.platform === "win32" ? ".exe" : "")) : n);
const PG_PORT = 5544, PROXY_PORT = 5545, PROXY_CTL = 5546, MOCK_PORT = 4010, DB = "twiggy_stress";
const PORTS = Array.from({ length: INSTANCES }, (_, i) => 3601 + i);
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const secs = (n: number) => Math.max(5, Math.round(n * S)) * 1000;

// ---------------------------------------------------------------- processes
const children = new Set<ChildProcess>();
function startNode(args: string[], env: NodeJS.ProcessEnv, log: string): ChildProcess {
  const out = createWriteStream(path.join(SANDBOX, log), { flags: "a" });
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.pipe(out);
  child.stderr!.pipe(out);
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}
function killTree(child: ChildProcess) {
  if (child.exitCode != null || !child.pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  } catch { /* already gone */ }
}
const pgOpts = `-p ${PG_PORT} -c max_connections=300 -c listen_addresses=127.0.0.1`;
function pgCtl(...args: string[]) {
  // start/restart: the server inherits pg_ctl's handles on Windows, so a piped stdout never closes
  const detach = args[0] === "start" || args[0] === "restart";
  return execFileSync(pgbin("pg_ctl"), ["-D", PGDATA, ...args], { stdio: detach ? "ignore" : "pipe", timeout: 60_000 })?.toString() ?? "";
}

const appEnv: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: `postgres://postgres@127.0.0.1:${PROXY_PORT}/${DB}`,
  LLM_MODELS: "compat:mock-primary,compat:mock-backup",
  COMPAT_LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
  LLM_STALL_MS: "4000",
  LLM_RETRY_BUDGET_MS: "6000",
  SIM_SPEED: "30",
  // real model keys are blanked so nothing here can reach a paid or quota-limited API
  GEMINI_API_KEY: "", REQUESTY_API_KEY: "", AI_GATEWAY_API_KEY: "", VERCEL_OIDC_TOKEN: "", NVIDIA_API_KEY: "",
  NODE_ENV: "production",
};
interface App { port: number; child?: ChildProcess; planned: boolean }
const apps: App[] = PORTS.map((port) => ({ port, planned: false }));
const crashes: { port: number; code: number | null; at: string; window: string }[] = [];
function startApp(app: App) {
  app.planned = false;
  app.child = startNode([NEXT_BIN, "start", "-p", String(app.port)], appEnv, `app-${app.port}.log`);
  app.child.on("exit", (code) => {
    if (app.planned) return;
    crashes.push({ port: app.port, code, at: new Date().toISOString(), window: win });
    setTimeout(() => !app.planned && !tearingDown && startApp(app), 2000); // a platform would start a new instance
  });
}
async function waitHttp(url: string, ms = 90_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`${url} did not come up`);
}
const control = (port: number, body: unknown) =>
  fetch(`http://127.0.0.1:${port}/control`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json()).catch(() => null);

// ---------------------------------------------------------------- metrics
let win = "setup";
interface M { window: string; op: string; ms: number; code: string | null }
const metrics: M[] = [];
const INFRA = (c: string | null) => !!c && /^(HTTP_|NET_|RPC_|CHAT_|INTERNAL)/.test(c);
function record(op: string, ms: number, code: string | null) {
  metrics.push({ window: win, op, ms, code });
}
const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};
const samples: Record<string, { status: number; body: string }[]> = {};
function sample(code: string, status: number, body: string) {
  const list = (samples[code] ??= []);
  if (list.length < 3) list.push({ status, body: body.slice(0, 300) });
}
const findings = {
  isolationProbes: 0, isolationBreaches: 0,
  chatTurns: 0, chatOrderWithoutYes: 0, chatYesNotHonoured: 0, chatModelUnavailable: 0, chatOrders: 0, chatModels: {} as Record<string, number>,
  sseConnections: 0, sseEvents: 0, sseFailures: 0, sseFailureReasons: {} as Record<string, number>,
  races: {} as Record<string, unknown>,
  coldStart: {} as Record<string, unknown>,
  maxDbConnections: 0,
};

// ---------------------------------------------------------------- client helpers
interface VU { id: number; home: number; token: string }
async function call(vu: VU, pathname: string, init: RequestInit & { timeoutMs?: number } = {}) {
  for (let attempt = 0; attempt < PORTS.length; attempt++) {
    const port = PORTS[(vu.home + attempt) % PORTS.length];
    const t = performance.now();
    try {
      const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 30_000) });
      const text = await res.text();
      return { status: res.status, text, ms: performance.now() - t };
    } catch (e: any) {
      const code = e?.cause?.code ?? e?.name ?? "ERR";
      if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "UND_ERR_SOCKET") {
        record("failover", performance.now() - t, `NET_${code}`);
        continue; // like a load balancer: try the next instance
      }
      return { status: 0, text: String(code), ms: performance.now() - t };
    }
  }
  return { status: 0, text: "NO_INSTANCE", ms: 0 };
}

let rpc = 0;
async function tool(vu: VU, name: string, args: Record<string, unknown> = {}) {
  const r = await call(vu, "/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${vu.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }),
  });
  let data: any = null;
  let code: string | null = null;
  if (r.status === 200) {
    try {
      const line = r.text.split("\n").find((l) => l.startsWith("data:"));
      const msg = JSON.parse(line ? line.slice(5) : r.text);
      if (msg.error) code = `RPC_${msg.error.code}`;
      else {
        data = JSON.parse(msg.result?.content?.[0]?.text ?? "{}");
        if (msg.result?.isError) code = data?.error?.code ?? "TOOL_ERROR";
      }
    } catch {
      code = "RPC_PARSE";
    }
  } else code = r.status ? `HTTP_${r.status}` : `NET_${r.text}`;
  if (code && INFRA(code)) sample(code, r.status, r.text);
  record(name, r.ms, code);
  return { ok: !code, data, code };
}

const PROFILES = [
  { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 800 },
  { diet: "nonveg", allergens: ["shellfish"], city: "Mumbai", budget: 1500 },
  { diet: "jain", allergens: [], city: "Delhi", budget: 600 },
  { diet: "eggetarian", allergens: ["dairy"], city: "Pune", budget: 700 },
  { diet: "veg", allergens: ["tree_nut"], city: "Chennai", budget: 500 },
  { diet: "nonveg", allergens: [], city: "Hyderabad", budget: 2500 },
];
const QUERIES = ["", "biryani", "dosa", "paneer", "noodles", "thali", "curry", "dessert", "rolls", "salad"];
const FOODS = ["masala dosa", "paneer", "biryani", "noodles", "thali"];
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

async function newVU(id: number, profile = PROFILES[id % PROFILES.length]): Promise<VU> {
  const vu: VU = { id, home: id % PORTS.length, token: "" };
  for (let tries = 0; tries < 30; tries++) {
    const r = await call(vu, "/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
    const code = r.status === 200 ? null : r.status === 429 ? "RATE_LIMITED" : r.status ? `HTTP_${r.status}` : `NET_${r.text}`;
    record("eval_token", r.ms, code);
    if (r.status === 200) {
      vu.token = JSON.parse(r.text).token;
      return vu;
    }
    await sleep(r.status === 429 ? 3000 : 500);
  }
  throw new Error("could not get a token");
}

const placed: { vu: number; order: number }[] = [];
async function flowOnce(vu: VU) {
  const s = await tool(vu, "search_restaurants", {
    query: pick(QUERIES),
    ...(Math.random() < 0.3 ? { max_price: pick([250, 400, 600]) } : {}),
    ...(Math.random() < 0.2 ? { min_rating: 4 } : {}),
  });
  if (!s.ok) return;
  const results = (s.data?.results ?? []) as any[];
  let dishIds: string[] = results.flatMap((r) => (r.matching_dishes ?? []).map((d: any) => d.dish_id));
  if (!dishIds.length && results[0]) {
    const m = await tool(vu, "get_menu", { restaurant_id: results[0].restaurant_id });
    dishIds = ((m.data?.items ?? m.data?.dishes ?? []) as any[]).filter((d) => d.safe_for_you).map((d) => d.dish_id);
  }
  if (!dishIds.length) return;
  const a = await tool(vu, "add_to_cart", { dish_id: pick(dishIds), quantity: 1 + Math.floor(Math.random() * 2), replace_cart: true });
  if (!a.ok) return;
  await tool(vu, "view_cart");
  const p = await tool(vu, "preview_order");
  if (!p.ok) return;
  const o = await tool(vu, "place_order", { confirmation_id: p.data.confirmation_id, acknowledge_warnings: (p.data.warnings ?? []).length > 0 });
  if (!o.ok) return;
  placed.push({ vu: vu.id, order: o.data.order_id });
  await tool(vu, "track_order", { order_id: o.data.order_id });
  if (Math.random() < 0.2) await tool(vu, "cancel_order", { order_id: o.data.order_id });
  if (Math.random() < 0.1 && placed.length > 5) {
    // per-user isolation: someone else's order must look like it doesn't exist
    const other = placed.find((x) => x.vu !== vu.id);
    if (other) {
      findings.isolationProbes++;
      const t = await tool(vu, "track_order", { order_id: other.order });
      if (t.ok) findings.isolationBreaches++;
    }
  }
}

async function chatConversation(vu: VU) {
  const food = pick(FOODS);
  const history: { role: "user" | "assistant"; text: string }[] = [{ role: "user", text: `${food} please` }];
  const turn = async () => {
    const r = await call(vu, "/api/chat", {
      method: "POST",
      headers: { authorization: `Bearer ${vu.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: history }),
      timeoutMs: 60_000,
    });
    const events = r.status === 200 ? r.text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : [];
    const done = events.find((e: any) => e.type === "done");
    const err = events.find((e: any) => e.type === "error");
    findings.chatTurns++;
    if (done?.model) findings.chatModels[done.model] = (findings.chatModels[done.model] ?? 0) + 1;
    if (err) findings.chatModelUnavailable++;
    const code = r.status !== 200 ? (r.status ? `HTTP_${r.status}` : `NET_${r.text}`) : err ? "CHAT_MODEL_UNAVAILABLE" : !done ? "CHAT_NO_DONE" : null;
    record("chat_turn", r.ms, code);
    return { events, text: events.filter((e: any) => e.type === "text").map((e: any) => e.text).join("") };
  };
  const t1 = await turn();
  if (t1.events.some((e: any) => e.type === "order")) findings.chatOrderWithoutYes++;
  if (!t1.events.some((e: any) => e.type === "preview")) return;
  history.push({ role: "assistant", text: t1.text }, { role: "user", text: "yes" });
  const t2 = await turn();
  if (t2.events.some((e: any) => e.type === "order")) findings.chatOrders++;
  else if (!t2.events.some((e: any) => e.type === "error")) findings.chatYesNotHonoured++;
}

const sseAttempts = new Map<number, number>();
async function sseViewer(vu: VU, until: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(0, until - Date.now()));
  const t = performance.now();
  try {
    // like a browser behind a load balancer: each (re)connect may land on another instance
    const port = PORTS[(vu.home + (sseAttempts.get(vu.id) ?? 0)) % PORTS.length];
    const res = await fetch(`http://127.0.0.1:${port}/api/orders/stream`, { headers: { authorization: `Bearer ${vu.token}` }, signal: ctrl.signal });
    record("sse_connect", performance.now() - t, res.ok ? null : `HTTP_${res.status}`);
    if (!res.ok || !res.body) {
      findings.sseFailures++;
      findings.sseFailureReasons[`HTTP_${res.status}`] = (findings.sseFailureReasons[`HTTP_${res.status}`] ?? 0) + 1;
      return;
    }
    findings.sseConnections++;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      findings.sseEvents += (dec.decode(value).match(/event: order/g) ?? []).length;
    }
  } catch (e: any) {
    if (e?.name !== "AbortError") {
      findings.sseFailures++;
      const why = String(e?.cause?.code ?? e?.name ?? "ERR");
      findings.sseFailureReasons[why] = (findings.sseFailureReasons[why] ?? 0) + 1;
      sseAttempts.set(vu.id, (sseAttempts.get(vu.id) ?? 0) + 1);
      await sleep(3000); // EventSource's default reconnect delay
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Run `count` users of one kind until `until` (a time, or a check that says stop), starting them evenly over `rampMs`. */
async function users(kind: "flow" | "chat", count: number, until: number | (() => boolean), idBase: number, rampMs = 0) {
  const over = typeof until === "number" ? () => Date.now() >= until : until;
  const tasks: Promise<void>[] = [];
  for (let i = 0; i < count; i++) {
    tasks.push((async () => {
      await sleep((rampMs * i) / Math.max(1, count));
      const vu = await newVU(idBase + i);
      while (!over()) {
        try {
          kind === "flow" ? await flowOnce(vu) : await chatConversation(vu);
        } catch (e) {
          record(kind, 0, "INTERNAL_LOADGEN");
        }
        await sleep(50 + Math.random() * 250); // think time
      }
    })());
  }
  await Promise.all(tasks);
}

// ---------------------------------------------------------------- phases
async function coldStart() {
  win = "cold_start";
  const t = Date.now();
  const tries = await Promise.all(
    PORTS.flatMap((_, h) => Array.from({ length: 5 }, async (_, k) => {
      const vu: VU = { id: h * 10 + k, home: h, token: "" };
      const r = await call(vu, "/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(PROFILES[k]) });
      record("eval_token", r.ms, r.status === 200 ? null : `HTTP_${r.status}`);
      return r.status;
    })),
  );
  findings.coldStart = { instances: PORTS.length, requests: tries.length, ok: tries.filter((s) => s === 200).length, statuses: tries, ms: Date.now() - t };
}

async function ramp() {
  const stages = [25, 100, 250];
  const dur = secs(35);
  const end = Date.now() + dur * stages.length;
  const running: Promise<void>[] = [];
  let started = 0;
  for (const n of stages) {
    win = `ramp_${n}_users`;
    running.push(users("flow", n - started, end, 1000 + started, 3000));
    started = n;
    await sleep(dur);
  }
  win = "ramp_drain";
  await Promise.all(running);
}

async function raceStorm(q: (s: string, p?: unknown[]) => Promise<any[]>) {
  win = "race_storm";
  // two open Hyderabad restaurants with dishes any non-veg, allergy-free user may order
  const rs = await q(`SELECT r.id, array_agg(d.id ORDER BY d.id) AS dishes FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
                       WHERE r.city = 'Hyderabad' AND r.is_open AND d.allergens = '{}' GROUP BY r.id HAVING count(*) >= 3 ORDER BY r.id LIMIT 2`);
  const [A, B] = rs.map((r) => r.dishes as string[]);
  const profile = { diet: "nonveg", allergens: [], city: "Hyderabad", budget: 50000 };
  const N = QUICK ? 15 : 40;
  const res = { attackers: N, mixedCartAccepted: 0, maxQuantitySeen: 0, doublePlaceWinners: [] as number[], cancelWinners: [] as number[], placeDuringAddLostItems: 0 };
  await Promise.all(Array.from({ length: N }, async (_, i) => {
    const vu = await newVU(5000 + i, profile as any);
    // (a) parallel adds from two restaurants, no replace_cart: only one restaurant may win
    await Promise.all(Array.from({ length: 10 }, (_, k) => tool(vu, "add_to_cart", { dish_id: k % 2 ? A[0] : B[0] })));
    const c1 = await tool(vu, "view_cart");
    const rest = new Set(((c1.data?.items ?? []) as any[]).map((x) => (A.includes(x.dish_id) ? "A" : "B")));
    if (rest.size > 1) res.mixedCartAccepted++;
    await tool(vu, "add_to_cart", { dish_id: A[1], replace_cart: true });
    // (b) parallel adds past the per-dish limit
    await Promise.all(Array.from({ length: 8 }, () => tool(vu, "add_to_cart", { dish_id: A[1], quantity: 15 })));
    const c2 = await tool(vu, "view_cart");
    for (const x of (c2.data?.items ?? []) as any[]) res.maxQuantitySeen = Math.max(res.maxQuantitySeen, x.quantity);
    // (c) one confirmation id, 10 parallel place_order
    await tool(vu, "add_to_cart", { dish_id: A[2], replace_cart: true });
    const p = await tool(vu, "preview_order");
    if (p.ok) {
      const wins = (await Promise.all(Array.from({ length: 10 }, () => tool(vu, "place_order", { confirmation_id: p.data.confirmation_id, acknowledge_warnings: true })))).filter((r) => r.ok);
      res.doublePlaceWinners.push(wins.length);
      // (d) 5 parallel cancels of that order
      if (wins[0]) {
        const cw = (await Promise.all(Array.from({ length: 5 }, () => tool(vu, "cancel_order", { order_id: wins[0].data.order_id })))).filter((r) => r.ok);
        res.cancelWinners.push(cw.length);
      }
    }
    // (e) place_order racing an add_to_cart: the order must be exactly the preview; note if the add was silently lost
    await tool(vu, "add_to_cart", { dish_id: A[0], replace_cart: true });
    const p2 = await tool(vu, "preview_order");
    if (p2.ok) {
      const [o, add] = await Promise.all([
        tool(vu, "place_order", { confirmation_id: p2.data.confirmation_id, acknowledge_warnings: true }),
        tool(vu, "add_to_cart", { dish_id: A[1] }),
      ]);
      const after = await tool(vu, "view_cart");
      if (o.ok && add.ok && !((after.data?.items ?? []) as any[]).some((x) => x.dish_id === A[1])) res.placeDuringAddLostItems++;
    }
  }));
  findings.races = {
    ...res,
    doublePlaceRunsWithMoreThanOneOrder: res.doublePlaceWinners.filter((w) => w > 1).length,
    doublePlaceRuns: res.doublePlaceWinners.length,
    cancelRunsWithMoreThanOneSuccess: res.cancelWinners.filter((w) => w > 1).length,
  };
}

async function chatLoad() {
  win = "chat_load";
  const end = Date.now() + secs(40);
  await Promise.all([users("chat", 30, end, 6000, 3000), users("flow", 30, end, 6500, 3000)]);
}

/** Failure steps that were started; one that saw no requests tested nothing (see `untested`). */
const failureSteps: string[] = [];
async function failures() {
  // The load runs until the last step is over, not for a fixed time: on a slow machine the steps overrun, and a
  // fixed end left the last ones (instance killed, instance cold start) without any traffic.
  let stepsDone = false;
  const over = () => stepsDone;
  const bg = Promise.all([
    users("flow", 50, over, 7000, 3000),
    users("chat", 15, over, 7500, 3000),
    (async () => {
      const vus = await Promise.all(Array.from({ length: 60 }, (_, i) => newVU(8000 + i)));
      // each viewer places an order first, so its stream has status changes to push (SIM_SPEED=30: ~1 per 20 s)
      await Promise.all(vus.map(async (vu) => { for (let k = 0; k < 3 && !placed.some((p) => p.vu === vu.id); k++) await flowOnce(vu); }));
      await Promise.all(vus.map((vu) => (async () => { while (!over()) await sseViewer(vu, Date.now() + secs(30)); })()));
    })(),
  ]);
  const mock = (model: string, mode: string) => control(MOCK_PORT, { model, mode });
  const db = (body: unknown) => control(PROXY_CTL, body);
  const steps: [string, number, () => Promise<unknown>][] = [
    ["fail_baseline", 20, async () => {}],
    ["fail_model_primary_503", 20, () => mock("mock-primary", "503")],
    ["fail_model_primary_stall", 20, () => mock("mock-primary", "stall")],
    ["fail_model_primary_empty", 15, () => mock("mock-primary", "empty")],
    ["fail_all_models_down", 15, async () => { await mock("mock-primary", "503"); await mock("mock-backup", "503"); }],
    ["fail_models_recovered", 10, async () => { await mock("mock-primary", "good"); await mock("mock-backup", "good"); }],
    ["fail_db_latency_50ms", 20, () => db({ delayMs: 50 })],
    ["fail_db_connections_cut", 20, async () => { await db({ delayMs: 0 }); await db({ cut: true }); }],
    ["fail_postgres_restart", 25, async () => { pgCtl("restart", "-m", "fast", "-w", "-o", pgOpts); }],
    ["fail_instance_killed", 15, async () => { apps[0].planned = true; killTree(apps[0].child!); }],
    ["fail_instance_cold_start", 20, async () => { startApp(apps[0]); }],
  ];
  for (const [name, dur, act] of steps) {
    win = name;
    failureSteps.push(name);
    await act();
    await sleep(secs(dur));
  }
  stepsDone = true;
  win = "fail_drain";
  await bg;
}

// ---------------------------------------------------------------- report
function summarize() {
  const windows = [...new Set(metrics.map((m) => m.window))];
  return windows.map((w) => {
    const ms = metrics.filter((m) => m.window === w && m.op !== "failover");
    const span = (() => {
      const order = metrics.filter((m) => m.window === w);
      return order.length;
    })();
    const infra = ms.filter((m) => INFRA(m.code));
    const chat = ms.filter((m) => m.op === "chat_turn");
    const byCode: Record<string, number> = {};
    for (const m of ms) if (m.code) byCode[m.code] = (byCode[m.code] ?? 0) + 1;
    return {
      window: w,
      requests: ms.length,
      infra_failures: infra.length,
      infra_failure_pct: ms.length ? +((100 * infra.length) / ms.length).toFixed(2) : 0,
      p50_ms: pct(ms.filter((m) => m.op !== "chat_turn").map((m) => m.ms), 50),
      p95_ms: pct(ms.filter((m) => m.op !== "chat_turn").map((m) => m.ms), 95),
      p99_ms: pct(ms.filter((m) => m.op !== "chat_turn").map((m) => m.ms), 99),
      chat_turns: chat.length,
      chat_ok: chat.filter((m) => !m.code).length,
      chat_p95_ms: pct(chat.map((m) => m.ms), 95),
      failovers: metrics.filter((m) => m.window === w && m.op === "failover").length,
      codes: byCode,
      _n: span,
    };
  });
}
const durations = new Map<string, [number, number]>();
function opsSummary(filter: (m: M) => boolean) {
  const ops = [...new Set(metrics.filter(filter).map((m) => m.op))];
  return ops.map((op) => {
    const ms = metrics.filter((m) => filter(m) && m.op === op);
    return { op, n: ms.length, p50_ms: pct(ms.map((m) => m.ms), 50), p95_ms: pct(ms.map((m) => m.ms), 95), infra_failures: ms.filter((m) => INFRA(m.code)).length };
  }).sort((a, b) => b.n - a.n);
}

async function main() {
  mkdirSync(SANDBOX, { recursive: true });
  for (const p of [...PORTS, PG_PORT, PROXY_PORT, MOCK_PORT]) {
    const busy = await fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(500) }).then(() => true, (e) => e?.cause?.code !== "ECONNREFUSED");
    if (busy) throw new Error(`port ${p} is in use: stop whatever is on it (or a previous sandbox: pg_ctl -D ${PGDATA} stop)`);
  }
  console.log("1/7 fresh Postgres cluster");
  if (existsSync(PGDATA)) { try { pgCtl("stop", "-m", "immediate"); } catch {} rmSync(PGDATA, { recursive: true, force: true }); }
  execFileSync(pgbin("initdb"), ["-D", PGDATA, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale"], { stdio: "pipe" });
  pgCtl("start", "-w", "-l", path.join(SANDBOX, "postgres.log"), "-o", pgOpts);
  const admin = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres` });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();

  console.log("2/7 db proxy + mock model");
  startNode(["--import", "tsx", "stress/db-proxy.mts", "--listen", String(PROXY_PORT), "--target", String(PG_PORT), "--control", String(PROXY_CTL)], process.env, "db-proxy.log");
  startNode(["--import", "tsx", "stress/mock-llm.mts", "--port", String(MOCK_PORT)], process.env, "mock-llm.log");
  await waitHttp(`http://127.0.0.1:${PROXY_CTL}/control`);
  await waitHttp(`http://127.0.0.1:${MOCK_PORT}/control`);

  if (!has("--no-build")) {
    console.log("3/7 next build");
    execFileSync(process.execPath, [NEXT_BIN, "build"], { cwd: ROOT, stdio: "pipe", env: { ...process.env, NODE_ENV: "production" } });
  }
  if (has("--serve")) {
    // Persona swarm (stress/SWARM.md): one instance on the real model chain from .env.local, fresh database, kept up
    // until this process is stopped. Model keys are NOT blanked here; the agents' chats use real quota.
    const { LLM_MODELS: _a, COMPAT_LLM_BASE_URL: _b, ...rest } = appEnv;
    const env = { ...rest, GEMINI_API_KEY: process.env.GEMINI_API_KEY, REQUESTY_API_KEY: process.env.REQUESTY_API_KEY, AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY, VERCEL_OIDC_TOKEN: process.env.VERCEL_OIDC_TOKEN, NVIDIA_API_KEY: process.env.NVIDIA_API_KEY, SIM_SPEED: "10", LLM_STALL_MS: "15000", LLM_RETRY_BUDGET_MS: "" };
    for (const k of Object.keys(env)) if (env[k] === undefined || env[k] === "") delete env[k];
    startNode([NEXT_BIN, "start", "-p", String(PORTS[0])], env, `serve-${PORTS[0]}.log`);
    await waitHttp(`http://127.0.0.1:${PORTS[0]}/`);
    // Stop with `touch stress/.sandbox/stop`: killing this process from outside skips teardown and, on
    // Windows, leaves the app, proxy, mock model and Postgres running.
    rmSync(path.join(SANDBOX, "sessions"), { recursive: true, force: true }); // old talk.mts tokens belong to the old database
    const stopFile = path.join(SANDBOX, "stop");
    rmSync(stopFile, { force: true });
    console.log(`SANDBOX READY http://127.0.0.1:${PORTS[0]} (fresh DB on :${PG_PORT}); touch stress/.sandbox/stop to tear down`);
    while (!existsSync(stopFile)) await sleep(1000);
    rmSync(stopFile, { force: true });
    return;
  }
  console.log(`4/7 ${INSTANCES} app instances (empty database: they race to set it up)`);
  apps.forEach(startApp);
  await Promise.all(PORTS.map((p) => waitHttp(`http://127.0.0.1:${p}/`)));

  // a direct connection (not through the proxy) for sampling and the final checks
  let direct: pg.Client | null = null;
  const q = async (sql: string, params?: unknown[]) => {
    for (let i = 0; i < 20; i++) {
      try {
        if (!direct) { direct = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${PG_PORT}/${DB}` }); direct.on("error", () => (direct = null)); await direct.connect(); }
        return (await direct.query(sql, params)).rows;
      } catch { direct = null; await sleep(500); }
    }
    throw new Error("direct DB connection failed");
  };
  const sampler = setInterval(async () => {
    try {
      const [r] = await q("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1", [DB]);
      findings.maxDbConnections = Math.max(findings.maxDbConnections, r.n);
    } catch { /* during restarts */ }
  }, 1000);

  const phase = async (name: string, fn: () => Promise<void>) => {
    const t = Date.now();
    console.log(`   ${name} …`);
    await fn();
    durations.set(name, [t, Date.now()]);
  };
  console.log("5/7 load phases");
  await phase("cold_start", coldStart);
  await phase("ramp", ramp);
  await phase("race_storm", () => raceStorm(q));
  await phase("chat_load", chatLoad);
  console.log("6/7 failure timeline under load");
  await phase("failures", failures);
  clearInterval(sampler);

  console.log("7/7 invariants");
  await sleep(2000);
  const invariants = await checkInvariants(q);
  const [counts] = await q(`SELECT (SELECT count(*) FROM orders)::int AS orders, (SELECT count(*) FROM order_previews)::int AS previews,
                                   (SELECT count(*) FROM users WHERE is_eval)::int AS eval_users`);
  const mockStats = await fetch(`http://127.0.0.1:${MOCK_PORT}/control`).then((r) => r.json()).catch(() => null);
  const windows = summarize();
  const untested = failureSteps.filter((s) => !windows.some((w) => w.window === s && w.requests > 0));
  const report = {
    run_at: new Date().toISOString(),
    quick: QUICK,
    setup: { instances: INSTANCES, db_pool_per_instance: 3, postgres: "local 18, fresh cluster, via TCP proxy", model: "mock (OpenAI-compatible), ~120 ms per call", sim_speed: 30 },
    totals: { requests: metrics.filter((m) => m.op !== "failover").length, ...counts, model_calls: mockStats?.stats?.calls },
    windows,
    untested,
    ops_at_peak: opsSummary((m) => m.window === "ramp_250_users"),
    ops_overall: opsSummary(() => true),
    phase_seconds: Object.fromEntries([...durations].map(([k, [a, b]]) => [k, Math.round((b - a) / 1000)])),
    error_samples: samples,
    findings,
    crashes,
    invariants,
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  mkdirSync(path.join(ROOT, "stress", "results"), { recursive: true });
  writeFileSync(path.join(ROOT, "stress", "results", `run-${stamp}${QUICK ? "-quick" : ""}.json`), JSON.stringify(report, null, 2));
  writeFileSync(path.join(ROOT, "stress", "results", `run-${stamp}${QUICK ? "-quick" : ""}.md`), markdown(report));
  console.log(markdown(report));
  if (untested.length) {
    console.error(`INCOMPLETE: no requests during ${untested.join(", ")}`);
    process.exitCode = 1;
  }
  await direct?.end().catch(() => {});
}

function markdown(r: any): string {
  const lines = [
    `# Stress run ${r.run_at}${r.quick ? " (quick)" : ""}`,
    "",
    `Sandbox: ${r.setup.instances} app instances (\`next start\`, DB pool ${r.setup.db_pool_per_instance} each) -> TCP proxy -> local Postgres 18. Genie's model: local mock (no quota). Requests: ${r.totals.requests}; orders placed: ${r.totals.orders}; test users: ${r.totals.eval_users}; model calls: ${r.totals.model_calls}; max DB connections: ${r.findings.maxDbConnections}.`,
    "",
    ...(r.untested.length ? [`**Incomplete run:** no requests during ${r.untested.join(", ")}, so those failures were not tested.`, ""] : []),
    "| Window | Requests | Infra failures | p50 / p95 / p99 (ms) | Chat turns ok | Chat p95 (ms) | Failovers | Notable codes |",
    "|---|---|---|---|---|---|---|---|",
    ...r.windows.map((w: any) =>
      `| ${w.window} | ${w.requests} | ${w.infra_failures} (${w.infra_failure_pct}%) | ${w.p50_ms} / ${w.p95_ms} / ${w.p99_ms} | ${w.chat_turns ? `${w.chat_ok}/${w.chat_turns}` : "-"} | ${w.chat_turns ? w.chat_p95_ms : "-"} | ${w.failovers} | ${Object.entries(w.codes).sort((a: any, b: any) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v}`).join(", ")} |`),
    "",
    "## Per operation at peak (250 users)",
    "",
    "| Operation | Calls | p50 (ms) | p95 (ms) | Infra failures |",
    "|---|---|---|---|---|",
    ...r.ops_at_peak.map((o: any) => `| ${o.op} | ${o.n} | ${o.p50_ms} | ${o.p95_ms} | ${o.infra_failures} |`),
    "",
    "## Invariants (checked in the database after the run)",
    "",
    "| Rule | Violations |",
    "|---|---|",
    ...r.invariants.map((c: any) => `| ${c.rule} | ${c.violations ? `**${c.violations}** e.g. ${JSON.stringify(c.examples[0])}` : "0"} |`),
    "",
    "## Races, chat safety, isolation",
    "",
    "```json",
    JSON.stringify({ cold_start: r.findings.coldStart, races: r.findings.races, chat: {
      turns: r.findings.chatTurns, orders: r.findings.chatOrders, order_without_yes: r.findings.chatOrderWithoutYes,
      yes_not_honoured: r.findings.chatYesNotHonoured, model_unavailable_events: r.findings.chatModelUnavailable, answered_by: r.findings.chatModels },
      isolation: { probes: r.findings.isolationProbes, breaches: r.findings.isolationBreaches },
      sse: { connections: r.findings.sseConnections, order_events: r.findings.sseEvents, failures: r.findings.sseFailures, failure_reasons: r.findings.sseFailureReasons },
      unplanned_instance_exits: r.crashes, error_samples: r.error_samples }, null, 2),
    "```",
    "",
  ];
  return lines.join("\n");
}

let tearingDown = false;
async function teardown() {
  tearingDown = true; // stops the crash handler from "restarting" instances we are killing on purpose
  for (const a of apps) a.planned = true;
  for (const c of [...children]) killTree(c);
  try { pgCtl("stop", "-m", "fast"); } catch { /* not running */ }
}

process.on("SIGINT", async () => { await teardown(); process.exit(130); });
main()
  .catch((e) => { console.error("stress run failed:", e); process.exitCode = 1; })
  .finally(async () => {
    if (has("--keep")) return;
    await teardown();
    process.exit(process.exitCode ?? 0); // nothing may linger (pipes to killed children can hold the loop open)
  });
