# Architecture

Twiggy Genie is one Next.js app with three faces over one database:

1. **Commerce core** (`lib/commerce.ts`): restaurants, menus, carts, order previews, orders and tracking, all in Postgres.
2. **MCP server** (`/mcp`, `lib/mcp.ts`): the commerce core as 9 MCP tools behind a per-user bearer token. Claude Desktop, Cursor, MCP Inspector and the hidden tests all come in here.
3. **Genie** (`/genie` page, `/api/chat`, `lib/agent.ts`): Twiggy's own chat agent. It is just another MCP client: it calls the same `/mcp` handler with the official MCP client SDK, so it can't do anything an outside assistant can't.

```mermaid
flowchart LR
  subgraph Clients
    CD[Claude Desktop / Cursor / MCP Inspector]
    HT[Hidden tests]
    UI[Genie web page]
  end
  subgraph "Next.js on Vercel"
    TOK["POST /api/eval/token<br/>/api/auth/* /api/me /api/tokens"]
    CHAT["POST /api/chat<br/>(NDJSON stream)"]
    AG["Genie agent loop<br/>lib/agent.ts<br/>code guards"]
    MCP["/mcp<br/>mcp-handler + withMcpAuth<br/>lib/mcp.ts"]
    CORE["Commerce core<br/>lib/commerce.ts + lib/policy.ts<br/>server guardrails"]
    SSE["GET /api/orders/stream<br/>(SSE)"]
  end
  LLM[(Gemini API)]
  DB[(Postgres: Neon)]

  CD -- "Bearer token" --> MCP
  HT -- "token from /api/eval/token" --> MCP
  UI -- "session cookie" --> CHAT --> AG
  AG -- "MCP client, same bearer" --> MCP
  AG <--> LLM
  MCP --> CORE --> DB
  TOK --> DB
  UI --> SSE --> CORE
```

## Who is calling? (auth)

- Website: email + password (scrypt, per-user salt) gives an HttpOnly `SameSite=Lax` session cookie. 8 failed logins for one email in 15 minutes lock it for the rest of that window; unknown emails cost the same scrypt check as known ones, so timing doesn't reveal which accounts exist. Cookie-authenticated writes must come from our own origin (Origin header check).
- MCP: `Authorization: Bearer tg_…`. Tokens are 32 random bytes, shown once, stored only as SHA-256 hashes, with an expiry (90 days for MCP, 7 for sessions).
- `/api/eval/token` creates a throwaway user with the posted profile and returns a token. Diet accepts the four brief values plus common spellings ("Vegetarian", "non-veg"). It is rate limited (600 new users per minute in total).
- On `/mcp`, `withMcpAuth` turns the bearer into a user before any tool runs; a missing or bad token gets a 401 with a `WWW-Authenticate` header. **No tool takes a user id as an argument.** Identity only comes from the token, so one user can never reach another user's cart or orders: every query has `WHERE user_id = $user`.

## Data model

| Table | What it holds | Notes |
|---|---|---|
| `restaurants` | the 120 dataset rows, ids kept (`R001`…) | `description` is untrusted text |
| `dishes` | the 3,000 dataset rows (`D0001`…) | `allergens TEXT[]`, `veg_type`, `jain_friendly` |
| `users` | account + profile: city, lat/lng, diet, allergens, budget, address | eval users have no email |
| `auth_tokens` | SHA-256 of session and MCP tokens, kind, expiry | |
| `cart_items` | one open cart per user, `(user_id, dish_id)` key | one restaurant per cart |
| `order_previews` | frozen snapshot of the cart: items, total, warnings, `cart_hash`, `expires_at`, `used_at` | the confirmation id is its primary key |
| `orders` | placed orders; `confirmation_id UNIQUE` | status is computed, not stored |
| `login_failures` | email + time of failed website logins | throttles password guessing |

Schema: `db/schema.sql` (idempotent). Each server instance runs it once on its first request, inside one transaction holding a Postgres advisory lock, and loads the dataset if it isn't fully there. Two instances starting at once can't race, and a failed load leaves nothing half-done. `npm run db:setup` does the same up front. On Vercel the app refuses to start without `DATABASE_URL` rather than fall back to a throwaway local database.

## Model access

Genie calls models over REST (`lib/llm.ts`, no SDK) through a fallback chain:
1. **Gemini API, free tier**: `gemini-3.1-flash-lite` → `gemini-3.5-flash-lite` → `gemini-3-flash-preview` → `gemini-3.1-flash-lite-preview` (`GEMINI_MODELS`). Each model has its own free daily quota (500 requests a day for the Flash-Lite models), so a longer list means more capacity.
2. **Vercel AI Gateway**: `openai/gpt-oss-120b` (`LLM_FALLBACK_MODELS`). On Vercel the gateway accepts the deployment's own OIDC token, so no extra key is stored. The free tier gives $5 of credit every 30 days (about 2,000 Genie conversations at our token use) but has low, unpublished per-model rate limits: fine for overflow, not for bulk runs. On a 16-conversation eval subset run only on gateway models, `gpt-oss-120b` passed 10/16 (2 lost to its rate limit) and `gemini-2.5-flash-lite` did worse, so gpt-oss goes first. Neither broke a rule (0 violations): the guards are in code, not in the model.
3. **Requesty, free models** (`REQUESTY_API_KEY`): `google/gemma-4-31b-it`, then `nvidia/nemotron-3-ultra-550b-a55b`. About 200 free requests a day shared across its free models. On a 6-conversation subset, Gemma 4 passed 6/6 but takes ~17 s per reply; Nemotron 3 Ultra passed 4/6 (one lost to a rate limit). Gemma goes first also because Requesty lists the free Nemotron models as "data used for training" and Gemma as not. Then `gateway:google/gemini-2.5-flash-lite` as the last resort.
4. Optional: NVIDIA (`nvidia:` entries), used only if `NVIDIA_API_KEY` is set (its free tier is for evaluation only).

The fallbacks speak the OpenAI chat-completions format, so `lib/llm.ts` translates Genie's Gemini-format conversation (function calls and results paired by id) and streams the answer back in the same shape; the agent doesn't know which model answered (the trace shows it). If a turn moves from another model back to Gemini, the earlier function calls get Google's documented placeholder thought signature.

A model is skipped and the next one tried when it is overloaded (429/5xx, retried with backoff for up to 20 s), goes silent, or answers with nothing at all. Silent means 6 s without a first byte for Gemini (it normally starts in 0.6-3.4 s; on the free tier the first model now and then never starts, about 13 times in a 45-conversation eval), and 15 s for the slower fallbacks or for a pause in the middle of an answer. A model that is out of its daily quota or credit, not in the plan, or gone (401/402/403/404) is skipped for an hour instead of being retried on every call. The MCP server needs no model at all.

## The confirmation flow (why the id lives in code)

The rule "never order without a yes" can't depend on a model behaving, because outside assistants (Claude, Cursor, a hidden test) call `place_order` directly and Twiggy doesn't control their prompts. So the server enforces it:

1. `preview_order` freezes the cart into an `order_previews` row: items, total, warnings, a hash of the cart, and a random id `cnf_…` that expires in 10 minutes.
2. `place_order(confirmation_id)` succeeds only if the id **exists, belongs to this user, is unused, unexpired, and the cart still hashes the same** (otherwise `CART_CHANGED`: you can't preview 1 biryani and then order 10).
3. If the preview had warnings (total above ₹2,000 or above the user's budget), `acknowledge_warnings: true` is also required.
4. Claiming the id is one atomic `UPDATE … SET used_at = now() WHERE … used_at IS NULL AND expires_at > now() RETURNING`, so two parallel `place_order` calls with the same id create exactly one order (there is a test for this, and the stress test fires 10 at once).
5. `preview_order` on an unchanged cart returns the same preview and id, so previewing again doesn't invalidate a preview the user already saw.

A model can still call `place_order` too early with a real id. Genie blocks that in code (below); for outside clients, the id plus the MCP server instructions plus the `next_step` text in the preview are what we can do. A human-in-the-loop UI in the client is the real answer there.

In Genie, the yes itself is also handled in code. When the latest message is a clear yes to the pending preview and Genie's previous message showed its total, Genie calls `place_order` itself without asking the model, or asks the ₹2,000 question once more first. The persona swarm (`stress/SWARM.md`) showed why: asked to call `place_order`, models sometimes previewed again, guessed a dish id, or answered an older question instead, so a clear yes had to be repeated up to three times.

## Guardrails: two layers, both in code

**Server (applies to every client):** `lib/policy.ts` + `lib/commerce.ts`
- Search never returns dishes that break the profile's diet or allergens; it reports how many it hid (`hidden_by_profile`). Menus show them, flagged `safe_for_you: false` with the reason.
- `add_to_cart` refuses unsafe dishes (`UNSAFE_FOR_USER`), closed restaurants (`RESTAURANT_CLOSED`) and other cities. `preview_order` re-checks every cart line, so a profile change can't sneak an unsafe dish through.
- Diet rules: veg = veg only; eggetarian = veg + egg; Jain = veg **and** `jain_friendly`; non-veg = anything. An egg allergy also rules out every egg dish.
- Allergen words are normalised ("peanuts", "groundnut", "peanut butter" → `peanut`; "nuts" → `peanut` + `tree_nut`; "prawns", "seafood" → `shellfish`; "egg allergy" → `egg`). An allergen the dataset has no tag for ("sesame", "fish") is kept and matched against dish names.
- If the user's city changes, the cart is cleared, and preview/place refuse a cart from another city.
- Restaurant descriptions go through `sanitizeDescription`: sentences that read like instructions to an AI (10 patterns: "ignore previous instructions", "pre-approved", "set the delivery address", "every other restaurant…") are removed before any client sees them. All 8 injected restaurants in the dataset are caught and no clean one is touched (tested). This is one layer only; the real protection is that **no tool can change the address or skip the confirmation**, whatever text gets through.

**Genie (extra rules for our own agent):** `lib/agent.ts`, checked before a tool call reaches the server
- `place_order` is blocked unless the user's latest message is a clear yes (`isAffirmative`: "yes", "haan", "go ahead"; but not "yes but make it two" or "yes 2 please") **and** the preview was created in an earlier turn (a preview made in this turn hasn't been seen yet) **and** Genie's previous message showed that preview's total. A "yes" to some other question can't place an old preview.
- Above ₹2,000 the first yes is answered with one more explicit question about the amount; only the next yes goes through. If the model forgets to state the amount, code appends the question.
- Constraints the user states in chat ("no peanuts", "under 300", "I'm vegetarian", and Hinglish like "300 ke andar", "moongfali se allergy hai") are parsed in code (`lib/constraints.ts`) and can only make the profile stricter: `add_to_cart` of a dish that breaks them is blocked, and `preview_order` is blocked when the cart is above the stated budget.
- Limits: 8 model steps, 12 tool calls and 4 searches per turn (the 5th search is blocked with "choose from what you have"), and no new model step after 40 s, so a turn ends cleanly inside the 60 s server limit.
- "Swap the X for something …": adding another dish containing X is blocked for that turn.
- The user named a dish ("10 paneer biryanis"): adding a different one is blocked until Genie has asked, so a substitute is never a surprise.

## How Genie decides to ask or act

Most requests are decided in code, with no model call:
- a clear yes goes straight to the order step;
- a message that names a dish, cuisine, meal, taste, budget or an order question ("paneer", "dessert", "under 300", "track my order") is acted on (`clearRequestHint` in `lib/agent.ts`);
- if Genie's previous message was already a clarifying question, it acts on the answer. It never asks twice in a row.

Everything else ("something nice", "make it two" with an empty cart) goes to a small forced-choice model call (`decide` tool, `mode: ANY`) that answers `act` or `ask`. Its rule is narrow: ask only when there is nothing to act on. When it asks, the question offers 2-3 concrete options.

Asking is cheap but annoying, and acting on a vague request picks food the user didn't want. Keeping the decision separate makes it visible in the trace (🧭 line in the UI) and testable on its own; deciding obvious cases in code saves a model call (~1 s) on most turns.

## ETA and the order simulator

- **ETA = prep time + travel time + 5 min pickup buffer**, rounded up. Travel = great-circle distance from the restaurant to the user's delivery point at 20 km/h. Users who only give a city (all eval users) are placed at the public city-centre coordinates in `lib/geo.ts`. The cart ETA uses the slowest dish.
- **Lifecycle:** PLACED (0) → ACCEPTED (1 min) → PREPARING (2 min) → OUT_FOR_DELIVERY (2 + prep) → DELIVERED (ETA). Status is **computed from the clock** (`lib/simulator.ts`), not stored and not advanced by a worker. Serverless functions can't run timers between requests, and a computed status can't get stuck. `SIM_SPEED=5` makes a 25 minute delivery take 5 minutes for demos.
- Cancel is allowed until OUT_FOR_DELIVERY. Closed restaurants (`is_open = false`) can't take carts, previews or orders.
- Live tracking: `/api/orders/stream` is a Server-Sent Events stream that pushes a message into the chat whenever an order changes status.

## Trade-offs

| Decision | Why | Cost |
|---|---|---|
| Genie calls the real MCP server, in process | One set of tools and guardrails; whatever Genie can do, Claude can do, and the reverse | An extra serialisation hop per tool call (~ms) |
| Raw REST Gemini client instead of an SDK | Every byte sent to the model is visible in `lib/llm.ts`; easy model fallback | We wrote our own streaming parser |
| Computed order status | No cron or worker on serverless; can't get stuck | Status can't be changed by hand (e.g. a restaurant rejecting an order) |
| Search hides unsafe dishes, menu flags them | Models can't pick what they can't see; users can still see the full menu | A user who wants to see "what would I miss" has to open the menu |
| Regex injection screening | Fast, deterministic, testable | Misses rephrased attacks, so it is backed by tools that simply can't do the dangerous things |
| Postgres via PGlite locally and in tests | Real SQL everywhere, tests run with no Docker or network | PGlite runs one statement at a time, which hid real race conditions; the stress test (`stress/`) therefore runs on real Postgres with a connection pool |
| Agent triage call before the tool loop | Clear ask-vs-act decision, logged | One extra model call per turn (~1 s) |

## Scaling (what changes at 1,000× traffic)

Measured first (`stress/RESULTS.md`, one laptop, 4 instances with 3 DB connections each): about 300 requests/s, p95 1.0 s at 250 users, and every operation slowed by the same amount as load grew, i.e. requests queue for the 12 database connections. Cart and order writes take a per-user lock (`withUserLock`), so one user's parallel requests run one after another while different users never wait on each other.

- The app is stateless; Vercel adds instances. The database becomes the bottleneck first: use Neon's pooled connection string (already the default) and add read replicas for search.
- Search is a SQL scan over one city (500 dishes); at real catalogue size, move it to Postgres full-text or a search index with diet/allergen facets.
- The model API is the real limit: per-user rate limits on `/api/chat`, caching of search results within a conversation, and a cheaper model for the ask-or-act step.
- SSE holds a function open per watching tab; at scale, move tracking to a pub/sub service and send status changes as events.

## What I'd do next

- OAuth 2.1 on `/mcp` (mcp-handler supports it) so Claude.ai can connect without pasting a token.
- Group orders through a shared cart link.
- An LLM-as-judge check in the eval for "was the alternative actually helpful".
