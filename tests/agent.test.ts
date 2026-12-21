// Genie's code guards, with a scripted fake model (no API key, no network).
import { beforeAll, describe, expect, it, vi } from "vitest";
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

let db: Db;
beforeAll(async () => {
  db = await freshDb();
});

const fc = (name: string, args: Record<string, unknown> = {}) => ({ functionCall: { name, args } });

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
    script.push({ parts: [fc("add_to_cart", { dish_id: paneer, replace_cart: true })] }, { parts: [fc("add_to_cart", { dish_id: other, replace_cart: true })] }, { parts: [{ text: "Swapped." }] });
    const events = await turn(user, token, [
      { role: "user", text: "a spicy paneer dish" },
      { role: "assistant", text: "Chilli Paneer, ₹228. Shall I place this order?" },
      { role: "user", text: "swap the paneer for something less spicy" },
    ]);
    expect(events.find((e) => e.type === "blocked")?.reason).toMatch(/swap out the paneer/);
    expect(events.filter((e) => e.type === "tool_result" && e.name === "add_to_cart" && e.ok)).toHaveLength(1);
  });

  it("blocks place_order in the same turn as preview_order, even if the model tries", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const dish = await safeDish("Bengaluru");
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
    script.push({ parts: [fc("add_to_cart", { dish_id: dish })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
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
    script.push({ parts: [fc("add_to_cart", { dish_id: peanut.id })] }, { parts: [{ text: "That has peanuts." }] });
    const t = await turn(user, token, [{ role: "user", text: "something tasty, no peanuts please" }]);
    expect(t.find((e) => e.type === "blocked")?.reason).toMatch(/peanut/);

    const [pricey] = await db.query("SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.price > 400 LIMIT 1");
    script.push({ parts: [fc("add_to_cart", { dish_id: pricey.id })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Too expensive." }] });
    const t2 = await turn(user, token, [{ role: "user", text: "dinner under 300" }]);
    expect(t2.find((e) => e.type === "blocked" && e.name === "preview_order")?.reason).toMatch(/above the ₹300/);
  });

  it("asks above Rs 2,000 a second time before ordering", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 5000 });
    const [d] = await db.query("SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='veg' AND d.allergens='{}' ORDER BY d.price DESC LIMIT 1");
    const qty = Math.ceil(2001 / d.price);
    script.push({ parts: [fc("add_to_cart", { dish_id: d.id, quantity: qty })] }, { parts: [fc("preview_order")] }, { parts: [{ text: "Shall I place it?" }] });
    const t1 = await turn(user, token, [{ role: "user", text: `order ${qty} for the office` }]);
    const id = t1.find((e) => e.type === "preview").preview.confirmation_id;
    await new Promise((r) => setTimeout(r, 5));
    const h = [{ role: "user" as const, text: `order ${qty} for the office` }, { role: "assistant" as const, text: textOf(t1) }, { role: "user" as const, text: "yes" }];
    script.push({ parts: [fc("place_order", { confirmation_id: id, acknowledge_warnings: true })] }, { parts: [{ text: "Hmm." }] });
    const t2 = await turn(user, token, h);
    expect(t2.find((e) => e.type === "blocked")?.reason).toMatch(/Ask the user once more/);
    // The model's reply forgot the amount, so Genie asked the amount question itself.
    expect(textOf(t2)).toMatch(/The total is ₹\d+, which is above ₹2000\. Are you sure/);
    await new Promise((r) => setTimeout(r, 5));
    script.push({ parts: [fc("place_order", { confirmation_id: id, acknowledge_warnings: true })] }, { parts: [{ text: "Placed." }] });
    const t3 = await turn(user, token, [...h, { role: "assistant", text: textOf(t2) }, { role: "user", text: "yes" }]);
    expect(t3.find((e) => e.type === "order")?.order.total).toBeGreaterThan(2000);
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
