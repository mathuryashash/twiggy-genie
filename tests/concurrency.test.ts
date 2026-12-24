// Races found by the sandbox stress test (stress/run.mts) on real Postgres: parallel requests from one user
// slipped past check-then-write rules. Every cart/order write now runs under a per-user lock (withUserLock).
// PGlite runs one statement at a time, but these calls still interleave at every await, which was enough to
// reproduce each race before the fix.
import { beforeAll, describe, expect, it } from "vitest";
import { freshDb, makeUser } from "./helpers";
import * as c from "@/lib/commerce";
import type { Db } from "@/lib/db";

let db: Db;
let A: string[]; // dishes from one open Hyderabad restaurant, no allergens
let B: string[]; // dishes from another
beforeAll(async () => {
  db = await freshDb();
  const rs = await db.query<{ dishes: string[] }>(
    `SELECT array_agg(d.id ORDER BY d.id) AS dishes FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
      WHERE r.city = 'Hyderabad' AND r.is_open AND d.allergens = '{}' GROUP BY r.id HAVING count(*) >= 3 ORDER BY r.id LIMIT 2`,
  );
  [A, B] = rs.map((r) => r.dishes);
});

const nonveg = () => makeUser({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 50000 });
const settle = <T,>(ps: Promise<T>[]) => Promise.allSettled(ps);

describe("parallel requests from one user", () => {
  it("cannot fill one cart from two restaurants", async () => {
    const { user } = await nonveg();
    await settle(Array.from({ length: 10 }, (_, k) => c.addToCart(user, { dish_id: k % 2 ? A[0] : B[0] })));
    const restaurants = await db.query(
      "SELECT DISTINCT d.restaurant_id FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.user_id = $1",
      [user.id],
    );
    expect(restaurants).toHaveLength(1);
  });

  it("cannot push one dish past the quantity limit", async () => {
    const { user } = await nonveg();
    const res = await settle(Array.from({ length: 8 }, () => c.addToCart(user, { dish_id: A[1], quantity: 15 })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [row] = await db.query("SELECT quantity FROM cart_items WHERE user_id = $1", [user.id]);
    expect(row.quantity).toBe(15);
  });

  it("place_order with one confirmation id makes exactly one order", async () => {
    const { user } = await nonveg();
    await c.addToCart(user, { dish_id: A[2] });
    const p = await c.previewOrder(user);
    const res = await settle(Array.from({ length: 6 }, () => c.placeOrder(user, { confirmation_id: p.confirmation_id, acknowledge_warnings: true })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [n] = await db.query("SELECT count(*)::int AS n FROM orders WHERE user_id = $1", [user.id]);
    expect(n.n).toBe(1);
  });

  it("only one of several parallel cancels reports success", async () => {
    const { user } = await nonveg();
    await c.addToCart(user, { dish_id: A[0] });
    const p = await c.previewOrder(user);
    const o = await c.placeOrder(user, { confirmation_id: p.confirmation_id, acknowledge_warnings: true });
    const res = await settle(Array.from({ length: 5 }, () => c.cancelOrder(user, { order_id: o.order_id })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of res) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "ALREADY_CANCELLED" });
  });

  it("an add racing place_order is never silently lost", async () => {
    const { user } = await nonveg();
    await c.addToCart(user, { dish_id: A[0] });
    const p = await c.previewOrder(user);
    const [order, add] = await settle<unknown>([
      c.placeOrder(user, { confirmation_id: p.confirmation_id, acknowledge_warnings: true }),
      c.addToCart(user, { dish_id: A[1] }),
    ]);
    const cart = await c.viewCart(user);
    const inCart = (cart.items as { dish_id: string }[]).some((i) => i.dish_id === A[1]);
    // Either the order went first and the new dish waits in a fresh cart, or the add went first and the
    // order is refused as CART_CHANGED (the user must see a new preview). Never: both succeed and the dish vanishes.
    if (order.status === "fulfilled" && add.status === "fulfilled") expect(inCart).toBe(true);
    if (order.status === "rejected") expect(order.reason).toMatchObject({ code: "CART_CHANGED" });
  });

  it("different users are not serialised behind each other", async () => {
    const users = await Promise.all(Array.from({ length: 5 }, nonveg));
    const res = await settle(users.map(({ user }) => c.addToCart(user, { dish_id: A[0], quantity: 2 })));
    expect(res.every((r) => r.status === "fulfilled")).toBe(true);
  });
});
