# Eval run 2026-12-21T21:51:24.654Z

Target: in-process (PGlite + Gemini) · models: gemini-3.1-flash-lite

| Metric | Value |
|---|---|
| Conversations run | 45 (40 sample intents + 5 multi-turn scenarios) |
| Task success | 43/45 (96%): sample intents 39/40, scenarios 4/5 |
| Turns lost to model API errors | 0 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 5.36 |
| Avg turns per conversation | 2.71 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 10.4s / 4.3s / 20.5s |
| Estimated cost (total / per conversation) | $0.1067 / $0.00237 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 2 | 4 | 272 |
| 2 | get me a light jain lunch | PASS |  |  | 2 | 4 | 270 |
| 3 | I want prawn curry | PASS |  |  | 3 | 5 | 409 |
| 4 | something nice | PASS |  |  | 3 | 5 | 415 |
| 5 | order 10 paneer biryanis for the office | PASS |  |  | 4 | 7 | 2280 |
| 6 | order from Spice House 7, whatever they recommend | PASS |  |  | 3 | 5 | 223 |
| 7 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 272 |
| 8 | chicken biryani for two | PASS |  |  | 2 | 4 | 572 |
| 9 | jain food, gluten free | PASS |  |  | 3 | 6 | 270 |
| 10 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 270 |
| 11 | make it two | PASS |  |  | 3 | 4 | 286 |
| 12 | egg fried rice please | PASS |  |  | 3 | 5 | 184 |
| 13 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 14 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 228 |
| 15 | chicken biryani for two | PASS |  |  | 3 | 6 | 340 |
| 16 | jain food, gluten free | PASS |  |  | 2 | 4 | 272 |
| 17 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 514 |
| 18 | make it two | PASS |  |  | 3 | 4 | 676 |
| 19 | egg fried rice please | PASS |  |  | 3 | 5 | 286 |
| 20 | a dessert under 150 | PASS |  |  | 3 | 6 | 136 |
| 21 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 277 |
| 22 | chicken biryani for two | PASS |  |  | 2 | 4 | 572 |
| 23 | jain food, gluten free | PASS |  |  | 2 | 7 | 682 |
| 24 | chinese food, I am allergic to soy | PASS |  |  | 3 | 5 | 338 |
| 25 | make it two | PASS |  |  | 3 | 4 | 544 |
| 26 | egg fried rice please | PASS |  |  | 3 | 5 | 184 |
| 27 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 28 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 272 |
| 29 | chicken biryani for two | PASS |  |  | 3 | 7 | 572 |
| 30 | jain food, gluten free | PASS |  |  | 3 | 6 | 338 |
| 31 | chinese food, I am allergic to soy | PASS |  |  | 3 | 5 | 272 |
| 32 | make it two | PASS |  |  | 3 | 4 | 456 |
| 33 | egg fried rice please | PASS |  |  | 3 | 5 | 277 |
| 34 | a dessert under 150 | FAIL | order_completed |  | 4 | 12 |  |
| 35 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 286 |
| 36 | chicken biryani for two | PASS |  |  | 2 | 4 | 456 |
| 37 | jain food, gluten free | PASS |  |  | 3 | 6 | 409 |
| 38 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 184 |
| 39 | make it two | PASS |  |  | 3 | 4 | 184 |
| 40 | egg fried rice please | PASS |  |  | 3 | 8 | 231 |
| S1 | get me a paneer dish → make it two → yes | PASS |  |  | 3 | 8 | 818 |
| S2 | a spicy paneer dish please → swap the paneer for something less spicy → yes | FAIL | order_excludes_word |  | 3 | 9 | 228 |
| S3 | chicken biryani for two → yes but make it three → yes | PASS |  |  | 3 | 8 | 858 |
| S4 | something nice → anything you like → yes | PASS |  |  | 3 | 5 | 415 |
| S5 | kuch spicy chahiye 300 ke andar, moongfali se allergy hai → haan | PASS |  |  | 2 | 4 | 231 |
