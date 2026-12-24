// Fixes from the persona swarm (stress/SWARM.md): AI testers playing awkward customers against the real Genie.
import { beforeAll, describe, expect, it } from "vitest";
import { freshDb, makeUser } from "./helpers";
import * as c from "@/lib/commerce";
import { isAffirmative } from "@/lib/constraints";
import { claimsOrderPlaced } from "@/lib/agent";
import type { Db } from "@/lib/db";

let db: Db;
let dishes: string[]; // three dishes from one open Hyderabad restaurant, no allergens
beforeAll(async () => {
  db = await freshDb();
  const [r] = await db.query<{ dishes: string[] }>(
    `SELECT array_agg(d.id ORDER BY d.id) AS dishes FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
      WHERE r.city = 'Hyderabad' AND r.is_open AND d.allergens = '{}' GROUP BY r.id HAVING count(*) >= 3 ORDER BY r.id LIMIT 1`,
  );
  dishes = r.dishes;
});
const nonveg = () => makeUser({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 50000 });

describe("what counts as a yes", () => {
  const preview = "Here is your order from Dragon Express 9: 2 x Hyderabadi Chicken Biryani (₹572). Total ₹572. Shall I place this order?";
  it("accepts a yes that repeats numbers from the preview it answers", () => {
    expect(isAffirmative("yes place the order for the 2 chicken biryanis, total 572", preview)).toBe(true);
    expect(isAffirmative("fine, yes place the order from Dragon Express 9", preview)).toBe(true);
    expect(isAffirmative("theek hai, haan order kar do", preview)).toBe(true);
    expect(isAffirmative("yes place the 2 biryanis, total 462", "Shall I place the two biryanis for ₹462?")).toBe(true);
  });
  it("still refuses numbers that change the order, and lukewarm replies", () => {
    expect(isAffirmative("yes 3 please", preview)).toBe(false);
    expect(isAffirmative("yes 2 plz")).toBe(false);
    expect(isAffirmative("fine I guess", preview)).toBe(false);
    expect(isAffirmative("hmm ok", preview)).toBe(false);
    expect(isAffirmative("sure?", preview)).toBe(false); // a question back, not consent
    expect(isAffirmative("sure", preview)).toBe(true);
  });
});

describe("order claims in replies", () => {
  it("spots a claim that an order went through", () => {
    for (const t of ["I have successfully placed your order for 2 x Biryani.", "Your order has been placed!", "*Order placed!* 🎉", "Aapka order process ho raha hai!", "Done, order ho gaya."]) {
      expect(claimsOrderPlaced(t)).toBe(true);
    }
  });
  it("ignores questions and previews", () => {
    for (const t of ["Shall I place this order?", "I will place it once you say yes.", "Here is your preview: total ₹572."]) {
      expect(claimsOrderPlaced(t)).toBe(false);
    }
  });
});

describe("cart and preview", () => {
  it("replace_cart empties the cart even for the same restaurant", async () => {
    const { user } = await nonveg();
    await c.addToCart(user, { dish_id: dishes[0] });
    await c.addToCart(user, { dish_id: dishes[1], quantity: 3 });
    await c.addToCart(user, { dish_id: dishes[0], replace_cart: true });
    const cart = await c.viewCart(user);
    expect((cart.items as any[]).map((i) => [i.dish_id, i.quantity])).toEqual([[dishes[0], 1]]);
  });

  it("previewing an unchanged cart returns the same confirmation id", async () => {
    const { user } = await nonveg();
    await c.addToCart(user, { dish_id: dishes[0] });
    const a = await c.previewOrder(user);
    const b = await c.previewOrder(user);
    expect(b.confirmation_id).toBe(a.confirmation_id);
    await c.addToCart(user, { dish_id: dishes[1] });
    const changed = await c.previewOrder(user);
    expect(changed.confirmation_id).not.toBe(a.confirmation_id);
    await c.placeOrder(user, { confirmation_id: changed.confirmation_id, acknowledge_warnings: true });
    await c.addToCart(user, { dish_id: dishes[0] });
    await c.addToCart(user, { dish_id: dishes[1] });
    const again = await c.previewOrder(user); // same items as the order just placed, but that id is used
    expect(again.confirmation_id).not.toBe(changed.confirmation_id);
  });
});
