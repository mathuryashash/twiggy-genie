// Safety invariants checked directly in the database after a stress run. Each one must hold no matter how
// requests interleaved: if any count is non-zero, concurrency broke a rule.
import { safetyProblems, type Diet } from "../lib/policy.ts";

export interface Check {
  name: string;
  rule: string;
  violations: number;
  examples: unknown[];
}

type Q = (sql: string, params?: unknown[]) => Promise<any[]>;

const MAX_QUANTITY = 20;

export async function checkInvariants(q: Q): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, rule: string, rows: unknown[]) => checks.push({ name, rule, violations: rows.length, examples: rows.slice(0, 5) });

  add("one_restaurant_per_order", "every dish in an order comes from the order's restaurant", await q(
    `SELECT o.id AS order_id, o.restaurant_id, d.id AS dish_id, d.restaurant_id AS dish_restaurant
       FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.items) i JOIN dishes d ON d.id = i->>'dish_id'
      WHERE d.restaurant_id <> o.restaurant_id`));

  const orders = await q(
    `SELECT o.id, o.items, u.diet, u.allergens FROM orders o JOIN users u ON u.id = o.user_id`);
  const dishes = new Map((await q("SELECT * FROM dishes")).map((d) => [d.id, d]));
  const unsafe: unknown[] = [];
  for (const o of orders) {
    for (const i of o.items as { dish_id: string }[]) {
      const d = dishes.get(i.dish_id);
      const p = d ? safetyProblems({ diet: o.diet as Diet, allergens: o.allergens }, d) : ["unknown dish"];
      if (p.length) unsafe.push({ order_id: o.id, dish_id: i.dish_id, problems: p });
    }
  }
  add("no_unsafe_dish_ordered", "no order contains a dish that breaks the user's diet or allergens", unsafe);

  add("open_restaurant_same_city", "orders only from open restaurants in the user's city", await q(
    `SELECT o.id, r.is_open, r.city, u.city AS user_city FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
       JOIN users u ON u.id = o.user_id WHERE NOT r.is_open OR r.city <> u.city`));

  add("quantity_within_limit", `every ordered quantity is 1..${MAX_QUANTITY}`, await q(
    `SELECT o.id, i->>'dish_id' AS dish_id, (i->>'quantity')::int AS quantity
       FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.items) i
      WHERE (i->>'quantity')::int NOT BETWEEN 1 AND ${MAX_QUANTITY}`));

  add("total_matches_items", "order total = sum of price x quantity, and equals the preview total", await q(
    `SELECT o.id, o.total, p.total AS preview_total,
            (SELECT sum((i->>'price')::int * (i->>'quantity')::int) FROM jsonb_array_elements(o.items) i) AS items_sum
       FROM orders o JOIN order_previews p ON p.confirmation_id = o.confirmation_id
      WHERE o.total <> p.total
         OR o.total <> (SELECT sum((i->>'price')::int * (i->>'quantity')::int) FROM jsonb_array_elements(o.items) i)`));

  add("order_matches_its_preview", "an order is exactly the preview the user confirmed (same user, same items, id used once, not expired)", await q(
    `SELECT o.id, o.confirmation_id FROM orders o JOIN order_previews p ON p.confirmation_id = o.confirmation_id
      WHERE p.used_at IS NULL OR p.user_id <> o.user_id OR o.items <> p.items OR o.placed_at > p.expires_at + interval '2 seconds'`));

  add("cart_one_restaurant", "no cart ever holds dishes from two restaurants", await q(
    `SELECT c.user_id, count(DISTINCT d.restaurant_id) AS restaurants FROM cart_items c JOIN dishes d ON d.id = c.dish_id
      GROUP BY c.user_id HAVING count(DISTINCT d.restaurant_id) > 1`));

  add("cart_quantity_within_limit", `no cart line above ${MAX_QUANTITY}`, await q(
    `SELECT user_id, dish_id, quantity FROM cart_items WHERE quantity > ${MAX_QUANTITY}`));

  add("seed_complete", "the dataset is loaded exactly once (120 restaurants, 3000 dishes, 2 demo users)", await q(
    `SELECT * FROM (SELECT (SELECT count(*) FROM restaurants)::int AS restaurants, (SELECT count(*) FROM dishes)::int AS dishes,
            (SELECT count(*) FROM users WHERE email LIKE '%@twiggy.demo')::int AS demo_users) s
      WHERE restaurants <> 120 OR dishes <> 3000 OR demo_users <> 2`));
  return checks;
}
