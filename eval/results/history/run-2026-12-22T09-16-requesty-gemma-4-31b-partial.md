# Eval run 2026-12-22T09:16:20.602Z

Target: in-process (PGlite + Gemini) · models: requesty:google/gemma-4-31b-it

| Metric | Value |
|---|---|
| Conversations run | 6 (4 sample intents + 2 multi-turn scenarios) |
| Task success | 6/6 (100%): sample intents 4/4, scenarios 2/2 |
| Turns lost to model API errors | 0 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 5.67 |
| Avg turns per conversation | 3 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 19.0s / 17.5s / 53.0s |
| Estimated cost (total / per conversation) | $0.0136 / $0.00226 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 2 | 4 | 272 |
| 4 | something nice | PASS |  |  | 3 | 4 | 341 |
| 6 | order from Spice House 7, whatever they recommend | PASS |  |  | 3 | 8 | 231 |
| 11 | make it two | PASS |  |  | 4 | 4 | 456 |
| S1 | get me a paneer dish → make it two → yes | PASS |  |  | 3 | 7 | 818 |
| S3 | chicken biryani for two → yes but make it three → yes | PASS |  |  | 3 | 7 | 858 |
