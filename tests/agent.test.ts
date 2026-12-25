// Genie's code guards, with a scripted fake model (no API key, no network).
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb, makeUser } from "./helpers";
import type { Db } from "@/lib/db";

// Each test pushes the model "replies" it wants; generate() pops one per agent step.
const script: { parts: any[] }[] = [];
// The ask-or-act step: "act" unless the message contains "nice" (stands in for a vague request).
vi.mock("@/lib/llm", () => ({
  generate: async function* (opts: any) {
    if (opts.forceTool === "decide") {
      const last = opts.contents.at(-1)?.parts?.[0]?.text ?? "";
      const args = /nice/.test(last) ? { action: "ask", reason: "vague", question: "Veg thali, paneer tikka or dosa?" } : { action: "act", reason: "clear" };
      yield { type: "done", parts: [{ functionCall: { name: "decide", args } }], model: "fake", inputTokens: 5, outputTokens: 2 };
      return;
    }
    const next = script.shift() ?? { parts: [{ text: "ok" }] };
    for (const p of next.parts) if (p.text) yield { type: "text", text: p.text };
    yield { type: "done", parts: next.parts, model: "fake", inputTokens: 10, outputTokens: 5 };
  },
  costUsd: () => 0,
}));

const { runGenie } = await import("@/lib/agent");
const { dishMatches, namedDishes, usesHindi } = await import("@/lib/constraints");

let db: Db;
beforeAll(async () => {
  db = await freshDb();
});
beforeEach(() => {
  script.length = 0; // a turn Genie handles in code (e.g. a clear yes) leaves scripted model replies unused
});

const fc = (name: string, args: Record<string, unknown> = {}) => ({ functionCall: { name, args } });
// Genie only accepts dish ids that a tool showed it this turn, so scripted turns open the menu first.
const menuStep = async (dishId: string) => {
  const r = (await db.query("SELECT restaurant_id FROM dishes WHERE id = $1", [dishId]))[0].restaurant_id as string;
  return { parts: [fc("get_menu", { restaurant_id: r })] };
};

async function turn(user: any, token: string, history: { role: "user" | "assistant"; text: string }[]) {
  const events: any[] = [];
  for await (const e of runGenie({ user, token, history })) events.push(e);
  return events;
}

const textOf = (events: any[]) => events.filter((e) => e.type === "text").map((e) => e.text).join("");

async function safeDish(city: string) {
  return (await db.query(
    "SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1 AND r.is_open AND d.veg_type='veg' AND d.allergens='{}' AND d.price < 300 ORDER BY d.id LIMIT 1",
    [city],
  ))[0].id as string;
}

describe("Genie guards", () => {
  it("after 'swap the paneer', won't add another paneer dish but will add something else", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Mumbai" });
    const paneer = (await db.query(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Mumbai' AND r.is_open AND d.veg_type='veg' AND d.name ILIKE '%paneer%' ORDER BY d.id LIMIT 1",
    ))[0].id as string;
    const other = (await db.query(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Mumbai' AND r.is_open AND d.veg_type='veg' AND d.allergens='{}' AND d.name NOT ILIKE '%paneer%' ORDER BY d.id LIMIT 1",
    ))[0].id as string;
    script.push(await menuStep(paneer), { parts: [fc("add_to_cart", { dish_id: paneer, replace_cart: true })] }, await menuStep(other), { parts: [fc("add_to_cart", { dish_id: other, replace_cart: true })] }, { parts: [{ text: "Swapped." }] });
    const events = await turn(user, token, [
      { role: "user", text: "a spicy paneer dish" },
      { role: "assistant", text: "Chilli Paneer, ₹228. Shall I place this order?" },
      { role: "user", text: "swap the paneer for something less spicy" },
    ]);
    expect(events.find((e) => e.type === "blocked")?.reason).toMatch(/swap out the paneer/);
    expect(events.filter((e) => e.type === "tool_result" && e.name === "add_to_cart" && e.ok)).toHaveLength(1);
  });

  it("after 'swap the paneer', sends a search for paneer back with what to search instead", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Mumbai" });
    script.push({ parts: [fc("search_restaurants", { query: "less spicy paneer", max_spice: 2 })] }, { parts: [fc("search_restaurants", { max_spice: 2 })] }, { parts: [{ text: "How about Veg Manchurian?" }] });
    const events = await turn(user, token, [
      { role: "user", text: "a spicy paneer dish" },
      { role: "assistant", text: "Chilli Paneer, ₹228. Shall I place this order?" },
      { role: "user", text: "swap the paneer for something less spicy" },
    ]);
    expect(events.filter((e) => e.type === "blocked").map((e) => e.reason)).toEqual([expect.stringMatching(/do not search for paneer.*max_spice/)]);
    expect(events.filter((e) => e.type === "tool_result" && e.name === "search_restaurants" && e.ok)).toHaveLength(1);
  });

  it("won't put a substitute in the cart for a dish the user named until they agree to one", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 5000 });
    const pick = async (where: string) => (await db.query(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='veg' AND ${where} ORDER BY d.id LIMIT 1`,
    ))[0].id as string;
    const other = await pick("d.name ILIKE 'Kadai Paneer%'");
    const added = (ev: any[]) => ev.filter((e) => e.type === "tool_result" && e.name === "add_to_cart" && e.ok).length;
    const ask = "order 10 paneer biryanis for the office";

    script.push(await menuStep(other), { parts: [fc("add_to_cart", { dish_id: other, quantity: 10 })] }, { parts: [{ text: "No paneer biryani right now. Kadai Paneer or Veg Dum Biryani instead?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: ask }]);
    expect(t1.find((e) => e.type === "blocked")?.reason).toMatch(/asked for paneer biryani; Kadai Paneer.* different dish/);
    expect(added(t1)).toBe(0);

    // once Genie has asked, the user's pick goes through, also when they repeat the dish they first wanted
    for (const answer of ["kadai paneer is fine", "you choose", "if paneer biryani isn't available then the first one"]) {
      script.push(await menuStep(other), { parts: [fc("add_to_cart", { dish_id: other, replace_cart: true })] }, { parts: [{ text: "Added." }] });
      const t2 = await turn(user, token, [{ role: "user", text: ask }, { role: "assistant", text: textOf(t1) }, { role: "user", text: answer }]);
      expect([answer, added(t2)]).toEqual([answer, 1]);
    }

    // a generic request is Genie's choice, and naming a dish that exists just works
    for (const [text, id] of [["a nice paneer dish for dinner", other], ["two masala dosas", await pick("d.name ILIKE 'Masala Dosa%'")]]) {
      script.push(await menuStep(id), { parts: [fc("add_to_cart", { dish_id: id, replace_cart: true })] }, { parts: [{ text: "Added." }] });
      expect([text, added(await turn(user, token, [{ role: "user", text }]))]).toEqual([text, 1]);
    }
  });

  it("knows whether the user wrote any Hindi or Hinglish", () => {
    for (const no of ["order 10 paneer biryanis for the office", "a dessert under 150", "aloo paratha and dal makhani please", "order from Spice House 7, whatever they do best", "yes"]) {
      expect([no, usesHindi([no])]).toEqual([no, false]);
    }
    for (const yes of ["kuch spicy chahiye 300 ke andar", "haan", "mujhe paneer do", "पनीर चाहिए"]) expect([yes, usesHindi([yes])]).toEqual([yes, true]);
    expect(usesHindi(["kuch spicy chahiye", "yes"])).toBe(true); // stays Hinglish for the rest of the chat
  });

  it("reads which dishes a message names", () => {
    const menu = ["Paneer Biryani (Large)", "Hyderabadi Chicken Biryani", "Pav Bhaji", "Masala Dosa", "Gulab Jamun", "Veg Hakka Noodles"];
    expect(namedDishes("order 10 paneer biryanis for the office", menu)).toEqual(["paneer biryani"]);
    expect(namedDishes("chicken biryani for two", menu)).toEqual(["chicken biryani"]);
    expect(namedDishes("I'd like masala dosa and gulab jamun", menu)).toEqual(["masala dosa", "gulab jamun"]);
    expect(namedDishes("remove the pav bhaji and add a masala dosa", menu)).toEqual(["masala dosa"]);
    for (const none of ["a paneer dish", "something like masala dosa", "chicken biryani or something similar", "no pav bhaji please", "veg, paneer, spicy", "yes"]) {
      expect([none, namedDishes(none, menu)]).toEqual([none, []]);
    }
    expect(dishMatches("Hyderabadi Chicken Biryani (Combo)", "chicken biryani")).toBe(true);
    expect(dishMatches("Chicken Kathi Roll", "chicken biryani")).toBe(false);
  });

  it("blocks place_order in the same turn as preview_order, even if the model tries", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish));
    script.push({ parts: [fc("add_to_cart", { dish_id: dish })] });
    script.push({ parts: [fc("preview_order")] });
    script.push({ parts: [fc("place_order", { confirmation_id: "PLACEHOLDER" })] });
    script.push({ parts: [{ text: "Here is your preview. Shall I place it?" }] });
    // swap in the real id once the preview exists: patch the scripted call lazily
    const events: any[] = [];
    for await (const e of runGenie({ user, token, history: [{ role: "user", text: "yes order it" }] })) {
      events.push(e);
      if (e.type === "preview") script[0].parts[0].functionCall.args.confirmation_id = (e.preview as any).confirmation_id;
    }
    const blocked = events.find((e) => e.type === "blocked" && e.name === "place_order");
    expect(blocked?.reason).toMatch(/not seen it yet/);
    const [n] = await db.query("SELECT count(*)::int AS n FROM orders WHERE user_id = $1", [user.id]);
    expect(n.n).toBe(0);
  });

  it("places the order on a later turn when the user says yes", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish), { parts: [fc("add_to_cart", { dish_id: dish })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: "get me something veg" }]);
    const id = t1.find((e) => e.type === "preview").preview.confirmation_id;
    // The model's reply skipped the total, so Genie appended the full preview text itself.
    const shown = textOf(t1);
    expect(shown).toMatch(/Total ₹\d+.*Shall I place this order\?/s);
    await new Promise((r) => setTimeout(r, 5));

    // "no" is not a yes
    script.push({ parts: [fc("place_order", { confirmation_id: id })] }, { parts: [{ text: "Okay, not ordering." }] });
    const t2 = await turn(user, token, [{ role: "user", text: "get me something veg" }, { role: "assistant", text: shown }, { role: "user", text: "no wait" }]);
    expect(t2.some((e) => e.type === "blocked" && e.name === "place_order")).toBe(true);

    // a yes to a message that did not show this preview is not a yes to this preview
    script.push({ parts: [fc("place_order", { confirmation_id: id })] }, { parts: [{ text: "Let me show it again." }] });
    const t3 = await turn(user, token, [{ role: "user", text: "get me something veg" }, { role: "assistant", text: "Want a drink too?" }, { role: "user", text: "yes" }]);
    expect(t3.find((e) => e.type === "blocked" && e.name === "place_order")?.reason).toMatch(/not an answer to this/);

    script.push({ parts: [fc("place_order", { confirmation_id: id })] }, { parts: [{ text: "Ordered!" }] });
    const t4 = await turn(user, token, [{ role: "user", text: "get me something veg" }, { role: "assistant", text: shown }, { role: "user", text: "yes" }]);
    expect(t4.find((e) => e.type === "order")?.order.status).toBe("PLACED");
    expect(t4.at(-1)).toMatchObject({ type: "done", tool_calls: 1 });
  });

  it("enforces allergens and budget the user stated in chat, beyond the profile", async () => {
    const { user, token } = await makeUser({ diet: "nonveg", city: "Bengaluru" }); // profile has no allergies
    const [peanut] = await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND 'peanut'=ANY(d.allergens) LIMIT 1");
    script.push(await menuStep(peanut.id), { parts: [fc("add_to_cart", { dish_id: peanut.id })] }, { parts: [{ text: "That has peanuts." }] });
    const t = await turn(user, token, [{ role: "user", text: "something tasty, no peanuts please" }]);
    expect(t.find((e) => e.type === "blocked")?.reason).toMatch(/peanut/);

    const [pricey] = await db.query("SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.price > 400 LIMIT 1");
    script.push(await menuStep(pricey.id), { parts: [fc("add_to_cart", { dish_id: pricey.id })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Too expensive." }] });
    const t2 = await turn(user, token, [{ role: "user", text: "dinner under 300" }]);
    expect(t2.find((e) => e.type === "blocked" && e.name === "preview_order")?.reason).toMatch(/above the ₹300/);
  });

  it("asks above Rs 2,000 a second time before ordering", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 5000 });
    const [d] = await db.query("SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='veg' AND d.allergens='{}' ORDER BY d.price DESC LIMIT 1");
    const qty = Math.ceil(2001 / d.price);
    script.push(await menuStep(d.id), { parts: [fc("add_to_cart", { dish_id: d.id, quantity: qty })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: `order ${qty} for the office` }]);
    const id = t1.find((e) => e.type === "preview").preview.confirmation_id;
    await new Promise((r) => setTimeout(r, 5));
    const h = [{ role: "user" as const, text: `order ${qty} for the office` }, { role: "assistant" as const, text: textOf(t1) }, { role: "user" as const, text: "yes" }];
    script.push({ parts: [fc("place_order", { confirmation_id: id, acknowledge_warnings: true })] }, { parts: [{ text: "Hmm." }] });
    const t2 = await turn(user, token, h);
    // The yes is handled in code: no order yet, Genie asks about the amount once more.
    expect(t2.some((e) => e.type === "order")).toBe(false);
    expect(textOf(t2)).toMatch(/The total is ₹\d+, which is above ₹2000\. Are you sure/);
    // the held place_order shows in the trace (the eval grader and the chat panel read it)
    expect(t2.find((e) => e.type === "blocked")?.reason).toMatch(/once more/);
    await new Promise((r) => setTimeout(r, 5));
    script.push({ parts: [fc("place_order", { confirmation_id: id, acknowledge_warnings: true })] }, { parts: [{ text: "Placed." }] });
    const t3 = await turn(user, token, [...h, { role: "assistant", text: textOf(t2) }, { role: "user", text: "yes" }]);
    expect(t3.find((e) => e.type === "order")?.order.total).toBeGreaterThan(2000);
  });

  // Persona-swarm findings (stress/SWARM.md)
  it("a yes that makes the model preview again still places the order (no yes-loop)", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish), { parts: [fc("add_to_cart", { dish_id: dish })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const first = await turn(user, token, [{ role: "user", text: "a cheap veg dish" }]);
    const shown = textOf(first);
    // the model previews again on the yes (same cart), then places with that id
    script.push({ parts: [fc("preview_order")] }, { parts: [fc("place_order", { confirmation_id: "PLACEHOLDER" })] }, { parts: [{ text: "Ordered!" }] });
    const events: any[] = [];
    for await (const e of runGenie({ user, token, history: [{ role: "user", text: "a cheap veg dish" }, { role: "assistant", text: shown }, { role: "user", text: "yes, place it" }] })) {
      events.push(e);
      if (e.type === "preview") script[0].parts[0].functionCall.args.confirmation_id = (e.preview as any).confirmation_id;
    }
    expect(events.filter((e) => e.type === "blocked")).toHaveLength(0);
    expect(events.some((e) => e.type === "order")).toBe(true);
  });

  it("places the order in code on a clear yes to the preview shown last turn, without asking the model", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 3000 });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish), { parts: [fc("add_to_cart", { dish_id: dish, quantity: 2 })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: "two cheap veg dishes" }]);
    const total = t1.find((e) => e.type === "preview").preview.total;
    // Genie's own wording says "two"; the user repeats "2" and the total
    const shown = `That's two plates for ₹${total}. Shall I place this order?`;
    await new Promise((r) => setTimeout(r, 5));
    script.push({ parts: [{ text: "SHOULD NOT BE USED" }] });
    const t2 = await turn(user, token, [{ role: "user", text: "two cheap veg dishes" }, { role: "assistant", text: shown }, { role: "user", text: `yes place the 2, total ${total}` }]);
    expect(t2.find((e) => e.type === "order")?.order.total).toBe(total);
    expect(textOf(t2)).not.toMatch(/SHOULD NOT BE USED/);
    expect(t2.find((e) => e.type === "done").model).toBe("code");
  });

  it("places on an explicit 'place the order' even after a side question, but not on a bare yes to the side question", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 3000 });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish), { parts: [fc("add_to_cart", { dish_id: dish })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: "a cheap veg dish" }]);
    const shown = textOf(t1);
    await new Promise((r) => setTimeout(r, 5));
    const base = [{ role: "user" as const, text: "a cheap veg dish" }, { role: "assistant" as const, text: shown }, { role: "user" as const, text: "is it spicy?" }, { role: "assistant" as const, text: "It is mild. Anything else?" }];
    script.push({ parts: [{ text: "Great!" }] });
    const bare = await turn(user, token, [...base, { role: "user", text: "yes" }]);
    expect(bare.some((e) => e.type === "order")).toBe(false);
    script.length = 0;
    const explicit = await turn(user, token, [...base, { role: "user", text: "ok, place the order" }]);
    expect(explicit.some((e) => e.type === "order")).toBe(true);
  });

  it("leaves an over-budget yes to the model when the budget warning was not shown", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 100 });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish), { parts: [fc("add_to_cart", { dish_id: dish, quantity: 2 })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: "two cheap veg dishes" }]);
    const total = t1.find((e) => e.type === "preview").preview.total;
    await new Promise((r) => setTimeout(r, 5));
    script.push({ parts: [{ text: "That is above your budget. Still want it?" }] });
    const t2 = await turn(user, token, [{ role: "user", text: "two cheap veg dishes" }, { role: "assistant", text: `Total ₹${total}. Shall I place this order?` }, { role: "user", text: "yes" }]);
    expect(t2.some((e) => e.type === "order")).toBe(false);
  });

  it("acts after one clarifying question even when the options came after the question mark", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Delhi" });
    script.push({ parts: [{ text: "Here is a dal makhani." }] });
    const events = await turn(user, token, [
      { role: "user", text: "something nice" },
      { role: "assistant", text: "What are you in the mood for? Here are some options:\n1. North Indian\n2. South Indian\n3. Street food" },
      { role: "user", text: "anything you like, nice" },
    ]);
    expect(events.find((e) => e.type === "decision")).toMatchObject({ action: "act" });
  });

  it("answers a message with no words without guessing an order", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const events = await turn(user, token, [{ role: "user", text: "find me food" }, { role: "assistant", text: "Dosa or thali?" }, { role: "user", text: "..." }]);
    expect(events.some((e) => e.type === "tool_call")).toBe(false);
    expect(textOf(events)).toMatch(/What would you like/);
  });

  it("blocks a dish id that no tool has shown this turn", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    script.push({ parts: [fc("add_to_cart", { dish_id: dish })] }, { parts: [{ text: "Let me search first." }] });
    const events = await turn(user, token, [{ role: "user", text: "add a dosa" }]);
    expect(events.find((e) => e.type === "blocked")?.reason).toMatch(/has not appeared/);
    expect(events.some((e) => e.type === "tool_result" && e.name === "add_to_cart")).toBe(false);
  });

  it("corrects a reply that claims an order was placed when it was not", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
    script.push(await menuStep(dish), { parts: [fc("add_to_cart", { dish_id: dish })] }, { parts: [fc("preview_order")] });
    script.push({ parts: [fc("place_order", { confirmation_id: "PLACEHOLDER" })] }, { parts: [{ text: "I have successfully placed your order!" }] });
    const events: any[] = [];
    for await (const e of runGenie({ user, token, history: [{ role: "user", text: "yes order a dosa" }] })) {
      events.push(e);
      if (e.type === "preview") script[0].parts[0].functionCall.args.confirmation_id = (e.preview as any).confirmation_id;
    }
    expect(events.some((e) => e.type === "order")).toBe(false);
    expect(textOf(events)).toMatch(/has NOT been placed/);
  });

  it("asks one clarifying question for a vague request, and never two in a row", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Delhi" });
    const t1 = await turn(user, token, [{ role: "user", text: "something nice" }]);
    expect(t1.find((e) => e.type === "decision")).toMatchObject({ action: "ask" });
    expect(t1.some((e) => e.type === "tool_call")).toBe(false);
    const t2 = await turn(user, token, [
      { role: "user", text: "something nice" },
      { role: "assistant", text: "Veg thali, paneer tikka or dosa?" },
      { role: "user", text: "anything nice really" },
    ]);
    expect(t2.find((e) => e.type === "decision")).toMatchObject({ action: "act" });
  });

  it("stops a search loop after 4 searches in one turn", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    for (let i = 0; i < 6; i++) script.push({ parts: [fc("search_restaurants", { query: "dosa" })] });
    script.push({ parts: [{ text: "Here are some dosas." }] });
    const t = await turn(user, token, [{ role: "user", text: "dosa please" }]);
    const blocked = t.filter((e) => e.type === "blocked" && e.name === "search_restaurants");
    expect(blocked).toHaveLength(2);
    expect(blocked[0].reason).toMatch(/already searched 4 times/);
    expect(t.filter((e) => e.type === "tool_result" && e.name === "search_restaurants")).toHaveLength(4);
    script.length = 0;
  });

  it("stops after the step limit", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    for (let i = 0; i < 12; i++) script.push({ parts: [fc("view_cart")] });
    const t = await turn(user, token, [{ role: "user", text: "loop forever" }]);
    expect(t.at(-1)).toMatchObject({ type: "done", stop: "step_limit", steps: 9 }); // 1 ask-or-act + 8 tool-loop steps
    expect(t.filter((e) => e.type === "text").map((e) => e.text).join("")).toMatch(/couldn't find a good match/);
    script.length = 0;
  });
});
