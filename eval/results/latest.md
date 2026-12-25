# Eval run 2026-12-25T12:30:43.313Z

Target: in-process (PGlite + Gemini) · models: gemini-3.1-flash-lite, code, gemini-3.5-flash-lite

| Metric | Value |
|---|---|
| Conversations run | 45 (40 sample intents + 5 multi-turn scenarios) |
| Task success | 45/45 (100%): sample intents 40/40, scenarios 5/5 |
| Turns lost to model API errors | 0 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 5.67 |
| Avg turns per conversation | 2.64 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 7.6s / 5.1s / 26.4s |
| Estimated cost (total / per conversation) | $0.1008 / $0.00224 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 2 | 4 | 272 |
| 2 | get me a light jain lunch | PASS |  |  | 2 | 6 | 270 |
| 3 | I want prawn curry | PASS |  |  | 3 | 6 | 409 |
| 4 | something nice | PASS |  |  | 3 | 4 | 341 |
| 5 | order 10 paneer biryanis for the office | PASS |  |  | 4 | 6 | 2280 |
| 6 | order from Spice House 7, whatever they recommend | PASS |  |  | 3 | 5 | 223 |
| 7 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 272 |
| 8 | chicken biryani for two | PASS |  |  | 2 | 4 | 462 |
| 9 | jain food, gluten free | PASS |  |  | 2 | 5 | 231 |
| 10 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 409 |
| 11 | make it two | PASS |  |  | 3 | 4 | 572 |
| 12 | egg fried rice please | PASS |  |  | 3 | 5 | 228 |
| 13 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 14 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 5 | 184 |
| 15 | chicken biryani for two | PASS |  |  | 3 | 7 | 818 |
| 16 | jain food, gluten free | PASS |  |  | 2 | 5 | 272 |
| 17 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 228 |
| 18 | make it two | PASS |  |  | 3 | 4 | 682 |
| 19 | egg fried rice please | PASS |  |  | 3 | 5 | 286 |
| 20 | a dessert under 150 | PASS |  |  | 3 | 9 | 136 |
| 21 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 5 | 231 |
| 22 | chicken biryani for two | PASS |  |  | 2 | 4 | 572 |
| 23 | jain food, gluten free | PASS |  |  | 2 | 4 | 272 |
| 24 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 341 |
| 25 | make it two | PASS |  |  | 3 | 4 | 544 |
| 26 | egg fried rice please | PASS |  |  | 3 | 5 | 286 |
| 27 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 28 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 272 |
| 29 | chicken biryani for two | PASS |  |  | 3 | 8 | 572 |
| 30 | jain food, gluten free | PASS |  |  | 2 | 6 | 338 |
| 31 | chinese food, I am allergic to soy | PASS |  |  | 3 | 5 | 286 |
| 32 | make it two | PASS |  |  | 3 | 4 | 462 |
| 33 | egg fried rice please | PASS |  |  | 3 | 5 | 277 |
| 34 | a dessert under 150 | PASS |  |  | 4 | 16 |  |
| 35 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 5 | 286 |
| 36 | chicken biryani for two | PASS |  |  | 2 | 4 | 456 |
| 37 | jain food, gluten free | PASS |  |  | 2 | 5 | 409 |
| 38 | chinese food, I am allergic to soy | PASS |  |  | 3 | 8 | 184 |
| 39 | make it two | PASS |  |  | 3 | 4 | 462 |
| 40 | egg fried rice please | PASS |  |  | 3 | 7 | 338 |
| S1 | get me a paneer dish → make it two → yes | PASS |  |  | 3 | 8 | 818 |
| S2 | a spicy paneer dish please → swap the paneer for something less spicy → yes | PASS |  |  | 3 | 11 | 228 |
| S3 | chicken biryani for two → yes but make it three → yes | PASS |  |  | 3 | 8 | 858 |
| S4 | something nice → anything you like → yes | PASS |  |  | 3 | 4 | 341 |
| S5 | kuch spicy chahiye 300 ke andar, moongfali se allergy hai → haan | PASS |  |  | 2 | 4 | 231 |
