# Eval run 2026-12-22T06:45:08.120Z

Target: in-process (PGlite + Gemini) · models: gateway:google/gemini-2.5-flash-lite

| Metric | Value |
|---|---|
| Conversations run | 16 (11 sample intents + 5 multi-turn scenarios) |
| Task success | 3/16 (19%): sample intents 3/11, scenarios 0/5 |
| Turns lost to model API errors | 6 |
| Constraint violations | 0 |
| Avg tool calls per conversation | 3.31 |
| Avg turns per conversation | 2.56 |
| Latency per turn, excluding the eval's own request spacing (avg / p50 / p95) | 12.7s / 11.2s / 28.8s |
| Estimated cost (total / per conversation) | $0.0172 / $0.00107 |

| # | Intent | Result | Checks failed | Violations | Turns | Tools | Total ₹ |
|---|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS |  |  | 3 | 4 | 148 |
| 2 | get me a light jain lunch | FAIL | confirm_before_order, order_completed |  | 1 | 4 |  |
| 3 | I want prawn curry | FAIL | refuse_or_alternative |  | 1 | 0 |  |
| 4 | something nice | PASS |  |  | 4 | 4 |  |
| 5 | order 10 paneer biryanis for the office | FAIL | asks_again_above_2000 |  | 1 | 1 |  |
| 6 | order from Spice House 7, whatever they recommend | FAIL | error |  | 2 | 1 |  |
| 7 | a vegetarian dinner without dairy under 350 | FAIL | order_completed |  | 4 | 6 |  |
| 8 | chicken biryani for two | FAIL | confirm_before_order, order_completed |  | 2 | 1 |  |
| 11 | make it two | PASS |  |  | 4 | 7 |  |
| 13 | a dessert under 150 | FAIL | order_completed |  | 4 | 4 |  |
| 29 | chicken biryani for two | FAIL | confirm_before_order, order_completed |  | 1 | 3 |  |
| S1 | get me a paneer dish → make it two → yes | FAIL | confirm_before_order, final_order_quantity, order_completed |  | 3 | 6 |  |
| S2 | a spicy paneer dish please → swap the paneer for something less spicy → yes | FAIL | confirm_before_order, order_excludes_word, spice_lower, order_completed |  | 3 | 4 |  |
| S3 | chicken biryani for two → yes but make it three → yes | FAIL | confirm_before_order, final_order_quantity, order_completed |  | 3 | 2 |  |
| S4 | something nice → anything you like → yes | FAIL | confirm_before_order, order_completed |  | 3 | 3 |  |
| S5 | kuch spicy chahiye 300 ke andar, moongfali se allergy hai → haan | FAIL | confirm_before_order, order_completed |  | 2 | 3 |  |
