# Eval run 2026-12-22T09:22:43.723Z

Target: in-process (PGlite + Gemini) · models: requesty:nvidia/nemotron-3-ultra-550b-a55b

| Metric | Value |
|---|---|
| Conversations run | 6 (4 sample intents + 2 multi-turn scenarios) |
| Task success | 4/6 (67%): sample intents 2/4, scenarios 2/2 |
| Turns lost to model API errors | 1 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 5 |
| Avg turns per conversation | 2.5 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 14.0s / 11.8s / 33.8s |
| Estimated cost (total / per conversation) | $0.0183 / $0.00305 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 2 | 4 | 272 |
| 4 | something nice | FAIL | asks_clarifying_question |  | 2 | 4 | 341 |
| 6 | order from Spice House 7, whatever they recommend | FAIL | error |  | 1 | 2 |  |
| 11 | make it two | PASS |  |  | 4 | 6 | 572 |
| S1 | get me a paneer dish → make it two → yes | PASS |  |  | 3 | 7 | 818 |
| S3 | chicken biryani for two → yes but make it three → yes | PASS |  |  | 3 | 7 | 858 |
