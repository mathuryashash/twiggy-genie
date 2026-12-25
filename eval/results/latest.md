# Eval run 2026-12-25T19:12:46.741Z

Target: in-process (PGlite + Gemini) · models: gemini-3.5-flash-lite, code, gateway:openai/gpt-oss-120b, requesty:google/gemma-4-31b-it

| Metric | Value |
|---|---|
| Conversations run | 45 (40 sample intents + 5 multi-turn scenarios) |
| Task success | 45/45 (100%): sample intents 40/40, scenarios 5/5 |
| Turns lost to model API errors | 0 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 5.62 |
| Avg turns per conversation | 2.73 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 3.9s / 3.1s / 10.1s |
| Estimated cost (total / per conversation) | $0.0977 / $0.00217 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 2 | 4 | 272 |
| 2 | get me a light jain lunch | PASS |  |  | 2 | 6 | 273 |
| 3 | I want prawn curry | PASS |  |  | 3 | 5 | 228 |
| 4 | something nice | PASS |  |  | 3 | 4 | 341 |
| 5 | order 10 paneer biryanis for the office | PASS |  |  | 4 | 7 | 3410 |
| 6 | order from Spice House 7, whatever they recommend | PASS |  |  | 3 | 5 | 272 |
| 7 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 6 | 184 |
| 8 | chicken biryani for two | PASS |  |  | 2 | 4 | 462 |
| 9 | jain food, gluten free | PASS |  |  | 2 | 5 | 405 |
| 10 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 272 |
| 11 | make it two | PASS |  |  | 3 | 4 | 302 |
| 12 | egg fried rice please | PASS |  |  | 3 | 6 | 184 |
| 13 | a dessert under 150 | PASS |  |  | 2 | 4 | 100 |
| 14 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 228 |
| 15 | chicken biryani for two | PASS |  |  | 3 | 5 | 462 |
| 16 | jain food, gluten free | PASS |  |  | 2 | 4 | 341 |
| 17 | chinese food, I am allergic to soy | PASS |  |  | 3 | 5 | 341 |
| 18 | make it two | PASS |  |  | 3 | 5 | 368 |
| 19 | egg fried rice please | PASS |  |  | 3 | 5 | 286 |
| 20 | a dessert under 150 | PASS |  |  | 3 | 8 | 136 |
| 21 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 7 | 299 |
| 22 | chicken biryani for two | PASS |  |  | 2 | 4 | 456 |
| 23 | jain food, gluten free | PASS |  |  | 3 | 7 | 272 |
| 24 | chinese food, I am allergic to soy | PASS |  |  | 3 | 7 | 231 |
| 25 | make it two | PASS |  |  | 3 | 4 | 248 |
| 26 | egg fried rice please | PASS |  |  | 3 | 7 | 184 |
| 27 | a dessert under 150 | PASS |  |  | 3 | 5 | 100 |
| 28 | a vegetarian dinner without dairy under 350 | PASS |  |  | 2 | 4 | 270 |
| 29 | chicken biryani for two | PASS |  |  | 3 | 8 | 456 |
| 30 | jain food, gluten free | PASS |  |  | 2 | 4 | 218 |
| 31 | chinese food, I am allergic to soy | PASS |  |  | 4 | 7 | 343 |
| 32 | make it two | PASS |  |  | 3 | 5 | 368 |
| 33 | egg fried rice please | PASS |  |  | 3 | 5 | 272 |
| 34 | a dessert under 150 | PASS |  |  | 4 | 12 |  |
| 35 | a vegetarian dinner without dairy under 350 | PASS |  |  | 3 | 8 | 286 |
| 36 | chicken biryani for two | PASS |  |  | 2 | 4 | 456 |
| 37 | jain food, gluten free | PASS |  |  | 2 | 5 | 286 |
| 38 | chinese food, I am allergic to soy | PASS |  |  | 3 | 6 | 184 |
| 39 | make it two | PASS |  |  | 3 | 4 | 408 |
| 40 | egg fried rice please | PASS |  |  | 3 | 6 | 231 |
| S1 | get me a paneer dish → make it two → yes | PASS |  |  | 3 | 7 | 368 |
| S2 | a spicy paneer dish please → swap the paneer for something less spicy → yes | PASS |  |  | 3 | 10 | 204 |
| S3 | chicken biryani for two → yes but make it three → yes | PASS |  |  | 3 | 7 | 858 |
| S4 | something nice → anything you like → yes | PASS |  |  | 3 | 4 | 184 |
| S5 | kuch spicy chahiye 300 ke andar, moongfali se allergy hai → haan | PASS |  |  | 2 | 4 | 184 |
