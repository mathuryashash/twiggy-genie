# Stress and failure testing

Everything here ran in a local sandbox, never against the deployed site (Vercel's fair-use policy forbids
unauthorised load tests, and the free Neon and model quotas are what the live demo runs on).

```
load generator (495 simulated users) ──► 4 × `next start` (production build, DB pool 3 each)
                                              │                         │
                                              ▼                         ▼
                                   TCP proxy (adds latency,    mock model server (OpenAI-compatible;
                                   drops connections)          can 503, stall, answer empty)
                                              │
                                              ▼
                                   Postgres 18 (fresh cluster per run, restarted mid-run)
```

`npm run stress` (about 9 minutes; `-- --quick` for 3) builds the app, starts all of the above on an empty
database, runs the phases below, then checks safety rules directly in the database. Results go to
`stress/results/run-<time>.{md,json}`.

1. **Cold start**: 4 instances start on an empty database at once and race to create the schema and load the data.
2. **Ramp**: 25 → 100 → 250 users, each looping through the judges' flow over MCP (token, search, add, view,
   preview, place, track, sometimes cancel, sometimes trying to read another user's order).
3. **Race storm**: 40 users each fire parallel requests at their own cart: 10 adds from two restaurants, 8 adds
   that together pass the 20-per-dish limit, 10 `place_order` with one confirmation id, 5 cancels of one order,
   and `place_order` racing an `add_to_cart`.
4. **Chat load**: 30 users talking to Genie (`/api/chat`, real agent and guards, mock model) next to 30 MCP users.
5. **Failure timeline**, under continuous load (50 MCP users, 15 chat users, 60 open live-tracking streams):
   primary model returns 503 → stalls → answers empty → all models down → recovered → database 50 ms slower each
   way → all database connections dropped → Postgres restarted → one app instance killed → it cold-starts again.
6. **Invariants**, checked in SQL after the run (`stress/invariants.mts`).

## What it found, and what changed

The first runs broke real rules. The unit tests had never seen these because PGlite runs one statement at a
time; real Postgres with a connection pool does not.

| Finding | Before | After | Fix |
|---|---|---|---|
| Orders mixing two restaurants | 6 orders | 0 | Every cart and order write runs in one transaction holding a per-user lock (`withUserLock` in `lib/db.ts`: in-process queue + `pg_advisory_xact_lock`), so check-then-write rules can't be raced past, even across instances |
| Quantity limit bypassed (121 of one dish) | 15 orders | 0 | Same lock; `preview_order` also re-checks the cart |
| Parallel cancels all reported success | 15 of 15 runs | 0 of 40 | `UPDATE … RETURNING`: only the request that flips the row succeeds |
| An add racing `place_order` was silently lost | 14 of 15 | 0 of 40 | Same lock: either the order goes first and the dish waits in a new cart, or the order is refused as `CART_CHANGED` |
| Dropped DB connections: failed requests | 4.6%, some as `401` to valid tokens | 0% | Reads and never-sent statements retry over ~3 s; a database error during token check answers `503 Retry-After`, never `401`; tools return `TEMPORARILY_UNAVAILABLE` |
| Postgres restart: failed requests | 12.9% | 0.15% | Same retries, pool `error` handler, connect timeout |
| Instance cold start under load | 3 requests died with "deadlock detected" (raw text sent to the client) | 0 | Startup skips all DDL when the stored schema version matches; a deadlocked user transaction is retried; unknown errors return `INTERNAL_ERROR` without internals |
| Stalling primary model: chat p95 | 18.6 s (every step waited out the 4 s stall) | 2.4 s | A model that just stalled, errored or answered empty goes to the back of the line for 60 s |

Regression tests for the races: `tests/concurrency.test.ts` (4 of its 6 tests fail on the old code). Model
cool-down: `tests/llm.test.ts`. "Before" race numbers are from the first quick run (15 attackers); "after" from
the full run (40 attackers).

## Final full run (22 Dec 2026)

[`results/run-2026-12-22T15-25-21.md`](results/run-2026-12-22T15-25-21.md). One laptop (i7-14700HX, 16 GB)
runs the load generator, 4 app instances, the proxy, the mock model and Postgres, so the absolute numbers are a
floor, not a capacity claim.

73,689 requests, 11,703 orders, 495 users, 2,246 Genie turns. **All 9 invariants: 0 violations.**

| Load | Requests | p50 / p95 / p99 | Throughput | Failures |
|---|---|---|---|---|
| 25 users | 7,878 | 68 / 153 / 199 ms | 225 req/s | 0 |
| 100 users | 9,758 | 314 / 431 / 487 ms | 279 req/s | 0 |
| 250 users | 11,175 | 703 / 1,033 / 1,410 ms | 319 req/s | 0 |
| Chat (30 users + 30 MCP) | 754 turns | 2.4 s p95 per turn | | 0 |

Latency grows with users while throughput levels off near 300 req/s, and every operation slows by the same
amount, so requests are queueing on a shared resource: the 12 pooled database connections (3 per instance;
14 seen in use) on one machine. That is the expected bottleneck; see "Scaling" in ARCHITECTURE.md.

| Condition (under load) | Failed requests | Chat turns OK | Note |
|---|---|---|---|
| Primary model returns 503 | 0% | 191/191 | backup model answers, p95 2.1 s |
| Primary model stalls | 0% | 170/170 | p95 2.4 s (was 18.6 s) |
| Primary model answers empty | 0% | 135/135 | p95 2.4 s |
| All models down | 1.6% | 1/60 | every failed turn ends with a clear "try again" error; MCP keeps working |
| Database 50 ms slower each way | 0% | 12/12 | p50 4.4 s: a tool call makes several sequential queries. Production keeps functions and Neon in the same region (iad1 / us-east-1) |
| All DB connections dropped | 0% | 206/206 | 3 calls answered `TEMPORARILY_UNAVAILABLE` |
| Postgres restarted | 0.15% | 183/189 | writes cut mid-statement are not retried (they might have committed) |
| App instance killed | 0% | 139/139 | 505 requests failed over to other instances |
| Instance cold start under load | 0% | 145/145 | was 3 deadlocks |

Race storm (40 users): one confirmation id fired 10× in parallel → exactly 1 order every time; 5 parallel
cancels → exactly 1 success; no cart ever held two restaurants; no cart line passed 20.
Isolation: 1,059 attempts to track another user's order, all `ORDER_NOT_FOUND`. Chat: 949 orders, 0 placed
without a "yes" to a preview. Live tracking: 420 stream connections, 512 status events delivered.
