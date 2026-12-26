# Eval run 2026-12-26T08:30:24.805Z

Target: in-process (PGlite + Gemini) · models: gemini-3.1-flash-lite, code, gemini-3.5-flash-lite, gemini-3-flash-preview, gemini-3.1-flash-lite-preview

| Metric | Value |
|---|---|
| Conversations run | 45 (40 sample intents + 5 multi-turn scenarios) |
| Task success | 45/45 (100%): sample intents 40/40, scenarios 5/5 |
| Turns lost to model API errors | 0 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 5.62 |
| Avg turns per conversation | 2.64 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 3.2s / 2.9s / 10.3s |
| Estimated cost (total / per conversation) | $0.1051 / $0.00234 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 2 | 4 | 272 |
| 2 | get me a light jain lunch | PASS |  |  | 2 | 4 | 272 |
| 3 | I want prawn curry | PASS |  |  | 3 | 5 | 228 |
| 4 | something nice | PASS |  |  | 3 | 4 | 341 |
| 5 | order 10 paneer biryanis for the office | PASS |  |  | 4 | 8 | 2280 |
| 6 | order from Spice House 7, whatever they recommend | PASS |  |  | 3 | 6 | 231 |
| 7 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 272 |
| 8 | chicken biryani for two | PASS |  |  | 2 | 4 | 462 |
| 9 | jain food, gluten free | PASS |  |  | 2 | 4 | 231 |
| 10 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 272 |
| 11 | make it two | PASS |  |  | 3 | 4 | 456 |
| 12 | egg fried rice please | PASS |  |  | 3 | 7 | 184 |
| 13 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 14 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 184 |
| 15 | chicken biryani for two | PASS |  |  | 3 | 13 | 230 |
| 16 | jain food, gluten free | PASS |  |  | 2 | 4 | 272 |
| 17 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 228 |
| 18 | make it two | PASS |  |  | 3 | 4 | 682 |
| 19 | egg fried rice please | PASS |  |  | 3 | 5 | 286 |
| 20 | a dessert under 150 | PASS |  |  | 3 | 9 | 136 |
| 21 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 231 |
| 22 | chicken biryani for two | PASS |  |  | 2 | 4 | 572 |
| 23 | jain food, gluten free | PASS |  |  | 2 | 6 | 286 |
| 24 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 286 |
| 25 | make it two | PASS |  |  | 3 | 4 | 818 |
| 26 | egg fried rice please | PASS |  |  | 3 | 5 | 286 |
| 27 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 28 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 228 |
| 29 | chicken biryani for two | PASS |  |  | 3 | 10 | 572 |
| 30 | jain food, gluten free | PASS |  |  | 2 | 4 | 272 |
| 31 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 409 |
| 32 | make it two | PASS |  |  | 3 | 4 | 368 |
| 33 | egg fried rice please | PASS |  |  | 3 | 6 | 231 |
| 34 | a dessert under 150 | PASS |  |  | 4 | 15 |  |
| 35 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 228 |
| 36 | chicken biryani for two | PASS |  |  | 2 | 4 | 456 |
| 37 | jain food, gluten free | PASS |  |  | 2 | 4 | 409 |
| 38 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 184 |
| 39 | make it two | PASS |  |  | 3 | 4 | 462 |
| 40 | egg fried rice please | PASS |  |  | 3 | 6 | 286 |
| S1 | get me a paneer dish → make it two → yes | PASS |  |  | 3 | 7 | 818 |
| S2 | a spicy paneer dish please → swap the paneer for something less spicy → yes | PASS |  |  | 3 | 10 | 228 |
| S3 | chicken biryani for two → yes but make it three → yes | PASS |  |  | 3 | 7 | 858 |
| S4 | something nice → anything you like → yes | PASS |  |  | 3 | 4 | 341 |
| S5 | kuch spicy chahiye 300 ke andar, moongfali se allergy hai → haan | PASS |  |  | 2 | 4 | 231 |
