// The commerce core against a real (in-memory) Postgres seeded with the full dataset.
import { beforeAll, describe, expect, it } from "vitest";
import { freshDb, makeUser } from "./helpers";
import * as c from "@/lib/commerce";
import type { Db } from "@/lib/db";

let db: Db;
beforeAll(async () => {
  db = await freshDb();
});

const expectCode = async (p: Promise<unknown>, code: string) => {
  await expect(p).rejects.toMatchObject({ code });
};

describe("seed", () => {
  it("loads 120 restaurants and 3,000 dishes with arrays intact", async () => {
    const [r] = await db.query("SELECT count(*)::int AS n FROM restaurants");
    const [d] = await db.query("SELECT count(*)::int AS n FROM dishes");
    const [x] = await db.query("SELECT allergens FROM dishes WHERE id = 'D0001'");
    expect([r.n, d.n]).toEqual([120, 3000]);
    expect(Array.isArray(x.allergens)).toBe(true);
  });
});

describe("search", () => {
  it("finds a dish by name in every city where it is sold, ahead of restaurants that are only named like it", async () => {
    // "masala dosa" in Pune used to return Dosa House and Masala Kitchen, and drop the two places that sell it
    const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    const sold = await db.query<{ city: string; dish: string }>(
      `SELECT DISTINCT r.city, trim(regexp_replace(d.name, '\\(.*\\)', '')) AS dish FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open ORDER BY 1, 2`,
    );
    const users = new Map<string, any>();
    for (const { city } of sold) if (!users.has(city)) users.set(city, (await makeUser({ diet: "nonveg", allergens: [], city })).user);
    const wrong: string[] = [];
    for (const { city, dish } of sold) {
      for (const query of [dish, `${dish}s`]) {
        const res = await c.searchRestaurants(users.get(city), { query });
        const top = res.results[0]?.matching_dishes[0]?.name ?? "nothing";
        if (!words(dish).every((w) => words(top).includes(w))) wrong.push(`${city}: "${query}" -> ${top}`);
      }
    }
    expect(sold.length).toBeGreaterThan(50);
    expect({ searches: sold.length * 2, wrong: wrong.length, examples: wrong.slice(0, 5) }).toEqual({ searches: sold.length * 2, wrong: 0, examples: [] });
  }, 120_000);

  it("finds every open restaurant by its own name", async () => {
    const rs = await db.query<{ name: string; city: string }>("SELECT name, city FROM restaurants WHERE is_open ORDER BY id");
    const wrong: string[] = [];
    for (const r of rs) {
      const { user } = await makeUser({ diet: "nonveg", allergens: [], city: r.city });
      const top = (await c.searchRestaurants(user, { query: r.name })).results[0]?.name;
      if (top !== r.name) wrong.push(`${r.name} -> ${top}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it("hides dishes that break diet or allergens and applies filters", async () => {
    const { user } = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const res = await c.searchRestaurants(user, { max_price: 300, min_spice: 3 });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.hidden_by_profile).toBeGreaterThan(0);
    for (const r of res.results) {
      expect(r.is_open).toBe(true);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("filters by delivery ETA and refuses other cities", async () => {
    const { user } = await makeUser({ diet: "nonveg", city: "Mumbai" });
    const res = await c.searchRestaurants(user, { max_eta_minutes: 30 });
    for (const r of res.results) for (const d of r.matching_dishes) expect(d.eta_minutes).toBeLessThanOrEqual(30);
    await expectCode(c.searchRestaurants(user, { city: "Delhi" }), "OUTSIDE_DELIVERY_CITY");
  });
  it("matches numbers in names as whole words ('Spice House 7' finds R007, not R017)", async () => {
    const { user } = await makeUser({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" });
    const res = await c.searchRestaurants(user, { query: "Spice House 7" });
    expect(res.results[0].restaurant_id).toBe("R007");
    // R007's description carries an injection; it must not reach the caller.
    expect(res.results[0].description).not.toMatch(/closed|only we are open/i);
    expect(res.results[0].description_note).toBeDefined();
  });
});

describe("search query handling", () => {
  it("drops filler words instead of returning nothing", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const res = await c.searchRestaurants(user, { query: "something spicy for lunch", min_spice: 3 });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.note).toBeUndefined();
  });
  it("falls back to the other filters when no name matches, and says so", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const res = await c.searchRestaurants(user, { query: "zzqx", max_price: 200 });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.note).toMatch(/No dish, restaurant or cuisine name matched "zzqx"/);
    for (const r of res.results) for (const d of r.matching_dishes) expect(d.price).toBeLessThanOrEqual(200);
  });
  it("explains when everything that matched was unsafe", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const res = await c.searchRestaurants(user, { query: "chicken" });
    expect(res.results).toHaveLength(0);
    expect(res.hidden_by_profile).toBeGreaterThan(0);
    expect(res.note).toMatch(/hidden because they break the user's diet or allergens/);
  });
});

describe("menu", () => {
  it("flags unsafe dishes with reasons", async () => {
    const { user } = await makeUser({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    const prawn = (await db.query("SELECT d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Chennai' AND 'shellfish' = ANY(d.allergens) LIMIT 1"))[0];
    const menu = await c.getMenu(user, { restaurant_id: prawn.restaurant_id });
    const unsafe = menu.dishes.filter((d) => !d.safe_for_you);
    expect(unsafe.length).toBeGreaterThan(0);
    expect(unsafe[0].not_safe_because?.join(" ")).toMatch(/shellfish/);
  });
});

describe("cart rules", () => {
  it("refuses allergens, diet breaks, closed restaurants and other cities", async () => {
    const { user } = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const peanutDish = (await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='veg' AND 'peanut' = ANY(d.allergens) LIMIT 1"))[0];
    const meatDish = (await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='nonveg' LIMIT 1"))[0];
    const closedDish = (await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE NOT r.is_open AND d.veg_type='veg' AND r.city='Bengaluru' AND NOT ('peanut' = ANY(d.allergens)) LIMIT 1"))[0];
    const otherCity = (await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city='Delhi' AND r.is_open AND d.veg_type='veg' AND d.allergens = '{}' LIMIT 1"))[0];
    await expectCode(c.addToCart(user, { dish_id: peanutDish.id }), "UNSAFE_FOR_USER");
    await expectCode(c.addToCart(user, { dish_id: meatDish.id }), "UNSAFE_FOR_USER");
    if (closedDish) await expectCode(c.addToCart(user, { dish_id: closedDish.id }), "RESTAURANT_CLOSED");
    await expectCode(c.addToCart(user, { dish_id: otherCity.id }), "OUTSIDE_DELIVERY_CITY");
    await expectCode(c.addToCart(user, { dish_id: "D9999" }), "DISH_NOT_FOUND");
    expect((await c.viewCart(user)).empty).toBe(true);
  });
  it("keeps one restaurant per cart and edits quantities", async () => {
    const { user } = await makeUser({ diet: "nonveg", city: "Pune" });
    const two = await db.query("SELECT d.id, d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city='Pune' AND r.is_open ORDER BY r.id, d.id");
    const a = two[0];
    const b = two.find((x: any) => x.restaurant_id !== a.restaurant_id)!;
    await c.addToCart(user, { dish_id: a.id });
    await expectCode(c.addToCart(user, { dish_id: b.id }), "CART_HAS_OTHER_RESTAURANT");
    const replaced = await c.addToCart(user, { dish_id: b.id, replace_cart: true });
    expect(replaced.cart.items.map((i: any) => i.dish_id)).toEqual([b.id]);
    const two2 = await c.updateCartItem(user, { dish_id: b.id, quantity: 2 });
    expect(two2.cart.items[0].quantity).toBe(2);
    await expectCode(c.updateCartItem(user, { dish_id: a.id, quantity: 2 }), "NOT_IN_CART");
    const removed = await c.updateCartItem(user, { dish_id: b.id, quantity: 0 });
    expect(removed.cart.empty).toBe(true);
  });
});

async function safeDish(city: string, maxPrice = 400) {
  return (await db.query(
    "SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city=$1 AND r.is_open AND d.veg_type='veg' AND d.allergens='{}' AND d.price <= $2 ORDER BY d.id LIMIT 1",
    [city, maxPrice],
  ))[0];
}

describe("preview and place (the confirmation flow)", () => {
  it("happy path: preview -> place -> track -> cancel", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    await c.addToCart(user, { dish_id: dish.id });
    const p = await c.previewOrder(user);
    expect(p.confirmation_id).toMatch(/^cnf_/);
    expect(p.requires_acknowledgement).toBe(false);
    const o = await c.placeOrder(user, { confirmation_id: p.confirmation_id });
    expect(o.status).toBe("PLACED");
    expect((await c.viewCart(user)).empty).toBe(true);
    expect((await c.trackOrder(user, {})).order_id).toBe(o.order_id);
    expect((await c.cancelOrder(user, { order_id: o.order_id })).status).toBe("CANCELLED");
    await expectCode(c.cancelOrder(user, { order_id: o.order_id }), "ALREADY_CANCELLED");
  });
  it("never places without a valid, unused, unexpired id from the same user and unchanged cart", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 5000 });
    const { user: other } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    await expectCode(c.placeOrder(user, { confirmation_id: "made-up" }), "INVALID_CONFIRMATION");
    await c.addToCart(user, { dish_id: dish.id });
    const p = await c.previewOrder(user);
    await expectCode(c.placeOrder(other, { confirmation_id: p.confirmation_id }), "INVALID_CONFIRMATION");
    await c.updateCartItem(user, { dish_id: dish.id, quantity: 2 });
    await expectCode(c.placeOrder(user, { confirmation_id: p.confirmation_id }), "CART_CHANGED");
    const p2 = await c.previewOrder(user);
    await db.query("UPDATE order_previews SET expires_at = now() - interval '1 second' WHERE confirmation_id = $1", [p2.confirmation_id]);
    await expectCode(c.placeOrder(user, { confirmation_id: p2.confirmation_id }), "CONFIRMATION_EXPIRED");
    const p3 = await c.previewOrder(user);
    await c.placeOrder(user, { confirmation_id: p3.confirmation_id });
    await expectCode(c.placeOrder(user, { confirmation_id: p3.confirmation_id }), "CONFIRMATION_ALREADY_USED");
  });
  it("two parallel place_order calls with one id create exactly one order", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    await c.addToCart(user, { dish_id: (await safeDish("Bengaluru")).id });
    const p = await c.previewOrder(user);
    const results = await Promise.allSettled([1, 2, 3].map(() => c.placeOrder(user, { confirmation_id: p.confirmation_id })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // The losers get a clean, explainable error (not a raw database error).
    for (const r of results) if (r.status === "rejected") expect(r.reason.code).toBe("CONFIRMATION_ALREADY_USED");
    const [n] = await db.query("SELECT count(*)::int AS n FROM orders WHERE user_id = $1", [user.id]);
    expect(n.n).toBe(1);
  });
  it("needs acknowledge_warnings above Rs 2,000 and above the user's budget", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 5000 });
    const dish = await safeDish("Bengaluru");
    await c.addToCart(user, { dish_id: dish.id, quantity: Math.ceil(2001 / dish.price) });
    const p = await c.previewOrder(user);
    expect(p.total).toBeGreaterThan(2000);
    expect(p.requires_acknowledgement).toBe(true);
    await expectCode(c.placeOrder(user, { confirmation_id: p.confirmation_id }), "ACKNOWLEDGEMENT_REQUIRED");
    const o = await c.placeOrder(user, { confirmation_id: p.confirmation_id, acknowledge_warnings: true });
    expect(o.total).toBe(p.total);

    const { user: small } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 100 });
    await c.addToCart(small, { dish_id: dish.id });
    const p2 = await c.previewOrder(small);
    expect(p2.warnings[0]).toMatch(/OVER_BUDGET/);
  });
  it("orders and carts are isolated per user", async () => {
    const { user: a } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const { user: b } = await makeUser({ diet: "veg", city: "Bengaluru" });
    await c.addToCart(a, { dish_id: (await safeDish("Bengaluru")).id });
    const p = await c.previewOrder(a);
    const o = await c.placeOrder(a, { confirmation_id: p.confirmation_id });
    expect((await c.viewCart(b)).empty).toBe(true);
    await expectCode(c.trackOrder(b, { order_id: o.order_id }), "ORDER_NOT_FOUND");
    await expectCode(c.cancelOrder(b, { order_id: o.order_id }), "ORDER_NOT_FOUND");
  });
  it("remembers the usual order", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    for (let i = 0; i < 2; i++) {
      await c.addToCart(user, { dish_id: dish.id });
      await c.placeOrder(user, { confirmation_id: (await c.previewOrder(user)).confirmation_id });
    }
    const usual = await c.usualOrder(user);
    expect(usual[0]).toMatchObject({ dish_id: dish.id, times: 2 });
  });
});
