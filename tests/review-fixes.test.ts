// Regression tests for the issues the review council found (see the commit message for the list).
import { beforeAll, describe, expect, it } from "vitest";
import { freshDb, makeUser } from "./helpers";
import { allergenConflicts, normalizeAllergens } from "@/lib/policy";
import { extractConstraints, isAffirmative, swapOutWord } from "@/lib/constraints";
import { clearRequestHint, mentionsAmount } from "@/lib/agent";
import { ensureSeeded, type Db } from "@/lib/db";
import * as c from "@/lib/commerce";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as login } from "@/app/api/auth/login/route";
import { PUT as putMe } from "@/app/api/me/route";

let db: Db;
beforeAll(async () => {
  db = await freshDb();
});

describe("allergen words", () => {
  it("finds known allergens inside longer phrases", () => {
    expect(normalizeAllergens(["Peanut Butter"])).toEqual(["peanut"]);
    expect(normalizeAllergens(["Egg allergy"])).toEqual(["egg"]);
    expect(normalizeAllergens(["Wheat/Gluten"])).toEqual(["gluten"]);
    expect(normalizeAllergens(["milk products", "soy beans"]).sort()).toEqual(["dairy", "soy"]);
    expect(normalizeAllergens(["seafood", "crustaceans"])).toEqual(["shellfish"]);
    expect(normalizeAllergens(["tree nuts allergy"])).toEqual(["tree_nut"]);
    expect(normalizeAllergens(["gluten-free"])).toEqual(["gluten"]);
    expect(normalizeAllergens(["moongfali"])).toEqual(["peanut"]);
  });
  it("keeps unknown allergens and matches them against dish names", () => {
    expect(normalizeAllergens(["Sesame"])).toEqual(["sesame"]);
    const fish = { veg_type: "nonveg" as const, jain_friendly: false, allergens: [], name: "Goan Fish Curry (Large)" };
    const dal = { veg_type: "veg" as const, jain_friendly: false, allergens: [], name: "Dal Fry" };
    expect(allergenConflicts(["fish"], fish)).toEqual(["fish"]);
    expect(allergenConflicts(["fish"], dal)).toEqual([]);
    expect(allergenConflicts(["sesame"], { ...dal, name: "Sesame Noodles" })).toEqual(["sesame"]);
  });
});

describe("Hinglish and confirmation words", () => {
  it("reads budgets and allergies said in Hinglish", () => {
    expect(extractConstraints(["kuch spicy chahiye 300 ke andar"]).maxTotal).toBe(300);
    expect(extractConstraints(["₹250 se kam mein"]).maxTotal).toBe(250);
    expect(extractConstraints(["400 rupees tak"]).maxTotal).toBe(400);
    expect(extractConstraints(["mujhe moongfali se allergy hai"]).allergens).toEqual(["peanut"]);
    expect(extractConstraints(["bina doodh ke kuch meetha"]).allergens).toEqual(["dairy"]);
    expect(extractConstraints(["30 minute mein chahiye"]).maxTotal).toBeNull();
  });
  it("a yes that carries a number is not a plain yes", () => {
    expect(isAffirmative("yes 2 plz")).toBe(false);
    expect(isAffirmative("haan")).toBe(true);
  });
  it("knows what the user wants swapped out", () => {
    expect(swapOutWord("swap the paneer for something less spicy")).toBe("paneer");
    expect(swapOutWord("replace my biryani with noodles")).toBe("biryani");
    expect(swapOutWord("something else instead of the dosa")).toBe("dosa");
    expect(swapOutWord("swap the paneer for a different paneer dish")).toBeNull();
    expect(swapOutWord("change the address")).toBeNull();
    expect(swapOutWord("make it two")).toBeNull();
  });
  it("matches amounts exactly", () => {
    expect(mentionsAmount("Total ₹1,234. Shall I place it?", 1234)).toBe(true);
    expect(mentionsAmount("Total ₹409", 40)).toBe(false);
    expect(mentionsAmount("Total ₹12345", 1234)).toBe(false);
  });
  it("decides 'act' in code only for clear requests", () => {
    expect(clearRequestHint("a dessert under 150")).toBe("dessert");
    expect(clearRequestHint("kuch spicy chahiye")).toBe("spicy");
    expect(clearRequestHint("something nice")).toBeNull();
    expect(clearRequestHint("make it two")).toBeNull();
  });
});

describe("/api/eval/token input", () => {
  const post = (body: unknown) => evalToken(new Request("http://x/api/eval/token", { method: "POST", body: JSON.stringify(body) }));
  it("accepts common diet spellings and a null budget", async () => {
    for (const diet of ["Vegetarian", "non-vegetarian", "Non Veg", "egg", " Jain "]) {
      expect((await post({ diet, allergens: [], city: "Pune", budget: 500 })).status).toBe(200);
    }
    expect((await post({ diet: "veg", allergens: [], city: "Pune", budget: null })).status).toBe(200);
    const [u] = await db.query("SELECT diet, budget FROM users WHERE is_eval ORDER BY id DESC LIMIT 1");
    expect(u).toMatchObject({ diet: "veg", budget: 500 });
  });
});

describe("city changes", () => {
  it("a cart from another city can't be previewed or ordered", async () => {
    const { user } = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    const [d] = await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open LIMIT 1");
    await c.addToCart(user, { dish_id: d.id });
    const p = await c.previewOrder(user);
    const moved = { ...user, city: "Mumbai", lat: 19.076, lng: 72.8777 };
    await expect(c.previewOrder(moved)).rejects.toMatchObject({ code: "OUTSIDE_DELIVERY_CITY" });
    await expect(c.placeOrder(moved, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "OUTSIDE_DELIVERY_CITY" });
  });
});

describe("website auth", () => {
  const req = (url: string, init: RequestInit & { headers?: Record<string, string> }) => new Request(`http://twiggy.test${url}`, init);
  it("throttles password guessing per email", async () => {
    const email = `guess${Date.now()}@example.com`;
    const res = await signup(req("/api/auth/signup", { method: "POST", body: JSON.stringify({ email, password: "correct-horse", city: "Delhi", diet: "veg" }) }));
    expect(res.status).toBe(201);
    for (let i = 0; i < 8; i++) {
      expect((await login(req("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: "wrong" }) }))).status).toBe(401);
    }
    const locked = await login(req("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: "correct-horse" }) }));
    expect(locked.status).toBe(429);
  });
  it("rejects cookie-authenticated writes from another site, and a partial update keeps the other fields", async () => {
    const email = `csrf${Date.now()}@example.com`;
    const res = await signup(req("/api/auth/signup", { method: "POST", body: JSON.stringify({ email, password: "correct-horse", city: "Delhi", diet: "veg", name: "Asha", address: "1 Janpath" }) }));
    const cookie = res.headers.get("set-cookie")!.split(";")[0];
    const evil = await putMe(req("/api/me", { method: "PUT", headers: { cookie, origin: "https://evil.example" }, body: JSON.stringify({ budget: 900 }) }));
    expect(evil.status).toBe(401);
    const ok = await putMe(req("/api/me", { method: "PUT", headers: { cookie, origin: "http://twiggy.test" }, body: JSON.stringify({ budget: 900 }) }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).user).toMatchObject({ budget: 900, name: "Asha", address: "1 Janpath", city: "Delhi" });
  });
});

describe("database setup", () => {
  it("is idempotent: running it again changes nothing", async () => {
    await ensureSeeded(db);
    const [r] = await db.query("SELECT count(*)::int AS n FROM dishes");
    const [u] = await db.query("SELECT count(*)::int AS n FROM users WHERE email LIKE '%@twiggy.demo'");
    expect([r.n, u.n]).toEqual([3000, 2]);
  });
});
