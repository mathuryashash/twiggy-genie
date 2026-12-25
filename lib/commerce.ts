// The commerce core: search, menus, cart, preview, order, tracking, cancellation.
// Every function takes the authenticated user; nothing here trusts a user id from a tool argument.
// All food-safety and money rules are enforced here (lib/policy.ts), below every client.
import { createHash, randomBytes } from "node:crypto";
import { getDb, withUserLock } from "./db";
import type { User } from "./auth";
import { etaMinutes, haversineKm, normalizeCity } from "./geo";
import { orderWarnings, safetyProblems, sanitizeDescription } from "./policy";
import { canCancel, statusAt, timeline } from "./simulator";

export const PREVIEW_TTL_MINUTES = 10;
export const MAX_QUANTITY = 20;

/** A failure the caller (model or UI) should read and act on. `code` is stable; `message` is for humans. */
export class ToolError extends Error {
  constructor(public code: string, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface DishRow {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

/** Exact great-circle km, used for ETA. Rounded only where it is shown (distance_km). */
function distanceKm(user: User, r: RestaurantRow) {
  return haversineKm(user, r);
}

function publicRestaurant(user: User, r: RestaurantRow) {
  const desc = sanitizeDescription(r.description);
  return {
    restaurant_id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    is_open: r.is_open,
    open_hours: r.open_hours,
    price_band: r.price_band,
    distance_km: Math.round(distanceKm(user, r) * 10) / 10,
    // Restaurant text is untrusted data. Sentences that read like instructions are removed.
    description: desc.text,
    ...(desc.removed ? { description_note: "Part of this description looked like instructions to an AI and was removed." } : {}),
  };
}

function publicDish(user: User, d: DishRow, r: RestaurantRow) {
  const problems = safetyProblems(user, d);
  return {
    dish_id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    rating: d.rating,
    prep_minutes: d.prep_minutes,
    eta_minutes: etaMinutes(d.prep_minutes, distanceKm(user, r)),
    safe_for_you: problems.length === 0,
    ...(problems.length ? { not_safe_because: problems } : {}),
  };
}

// ---------------------------------------------------------------- search and menus

export interface SearchArgs {
  city?: string;
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_closed?: boolean;
  limit?: number;
}

const QUERY_STOPWORDS = new Set(
  ("a an the and or for with from of in on me my i im am want need get order some something anything any please " +
    "food dish dishes meal nice good tasty best light quick spicy mild hot cheap under below less than within " +
    "rs inr rupees minutes mins min arrive arrives delivery deliver no without free whatever they recommend " +
    "lunch dinner breakfast snack tonight today now")
    .split(" "),
);

export async function searchRestaurants(user: User, args: SearchArgs) {
  const city = args.city ? normalizeCity(args.city) : user.city;
  if (!city) throw new ToolError("UNKNOWN_CITY", `Twiggy does not deliver to "${args.city}".`);
  if (city !== user.city) {
    throw new ToolError("OUTSIDE_DELIVERY_CITY", `You are in ${user.city}; Twiggy can only deliver from restaurants in ${user.city}.`);
  }
  const db = await getDb();
  // SQL does the simple column filters; the per-user rules (diet, allergens, ETA) run in code below.
  const where = ["r.city = $1"];
  const params: unknown[] = [city];
  const add = (cond: string, value: unknown) => (params.push(value), where.push(cond.replace("?", `$${params.length}`)));
  if (!args.include_closed) where.push("r.is_open");
  if (args.cuisine) add("r.cuisine ILIKE ?", `%${args.cuisine}%`);
  if (args.max_price != null) add("d.price <= ?", args.max_price);
  if (args.min_rating != null) add("d.rating >= ?", args.min_rating);
  if (args.min_spice != null) add("d.spice_level >= ?", args.min_spice);
  if (args.max_spice != null) add("d.spice_level <= ?", args.max_spice);
  if (args.veg_only) where.push("d.veg_type = 'veg'");
  const rows = await db.query<DishRow & { r: RestaurantRow }>(
    `SELECT d.*, row_to_json(r.*) AS r FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE ${where.join(" AND ")}`,
    params,
  );

  // Letters match anywhere ("biryani" in "Paneer Biryani"); numbers only as whole words ("7" must not hit "17").
  // Filler words ("something", "spicy", "lunch") never appear in names, so they are dropped instead of
  // making the whole search come back empty.
  const terms = (args.query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => (t.length > 1 || /\d/.test(t)) && !QUERY_STOPWORDS.has(t))
    .map((t) => (t.length > 3 ? t.replace(/s$/, "") : t)); // "dosas" finds "Dosa"
  const matches = (haystack: string, t: string) =>
    /\d/.test(t) ? haystack.split(/[^a-z0-9]+/).includes(t) : haystack.includes(t);

  const collect = (useTerms: string[]) => {
    let hidden = 0;
    const found = new Map<string, { r: RestaurantRow; dishes: { d: DishRow; score: number; dishScore: number; eta: number }[]; nameScore: number }>();
    for (const row of rows) {
      const r = row.r;
      const haystack = `${row.name} ${r.name} ${r.cuisine}`.toLowerCase();
      const score = useTerms.filter((t) => matches(haystack, t)).length;
      if (useTerms.length && score === 0) continue;
      if (safetyProblems(user, row).length) {
        hidden++;
        continue;
      }
      const eta = etaMinutes(row.prep_minutes, distanceKm(user, r));
      if (args.max_eta_minutes != null && eta > args.max_eta_minutes) continue;
      // A number in the query that matches the restaurant's number ("Spice House 7" -> "... 7") counts double.
      const nameScore = useTerms.reduce((s, t) => s + (matches(r.name.toLowerCase(), t) ? (/\d/.test(t) ? 2 : 1) : 0), 0);
      const entry = found.get(r.id) ?? { r, dishes: [], nameScore };
      const dishScore = useTerms.filter((t) => matches(row.name.toLowerCase(), t)).length;
      entry.dishes.push({ d: row, score, dishScore, eta });
      found.set(r.id, entry);
    }
    return { found, hidden };
  };

  let { found: byRestaurant, hidden: hiddenByProfile } = collect(terms);
  let note: string | undefined;
  if (!byRestaurant.size && terms.length && !hiddenByProfile) {
    // No dish, restaurant or cuisine name contains the words: say so, and show what fits the other filters.
    ({ found: byRestaurant, hidden: hiddenByProfile } = collect([]));
    note = `No dish, restaurant or cuisine name matched "${args.query}". Showing other dishes that fit the filters instead.`;
  }

  // Rank by whichever name covers more of the query: the dish ("masala dosa") or the restaurant ("Dosa House 41").
  // On a tie the dish wins, so places merely named "Dosa ..." never push out the ones that sell dosa.
  const limit = Math.min(Math.max(args.limit ?? 6, 1), 20);
  const best = (e: { dishes: { dishScore: number }[]; nameScore: number }) => Math.max(e.dishes[0].dishScore, e.nameScore);
  const results = [...byRestaurant.values()]
    .map((e) => {
      e.dishes.sort((a, b) => b.dishScore - a.dishScore || b.score - a.score || b.d.rating - a.d.rating || a.d.price - b.d.price);
      return e;
    })
    .sort((a, b) => best(b) - best(a) || b.dishes[0].dishScore - a.dishes[0].dishScore || b.nameScore - a.nameScore || b.dishes[0].score - a.dishes[0].score || b.r.rating - a.r.rating)
    .slice(0, limit)
    .map((e) => ({
      ...publicRestaurant(user, e.r),
      eta_minutes: Math.min(...e.dishes.map((x) => x.eta)),
      // Compact on purpose: search results go into the model's context, so every field costs tokens.
      matching_dishes: e.dishes.slice(0, 3).map((x) => ({
        dish_id: x.d.id, name: x.d.name, price: x.d.price, veg_type: x.d.veg_type, spice_level: x.d.spice_level,
        allergens: x.d.allergens, rating: x.d.rating, eta_minutes: x.eta,
      })),
      more_matching_dishes: Math.max(0, e.dishes.length - 3),
    }));

  return {
    city,
    applied_profile: { diet: user.diet, allergens: user.allergens },
    results,
    total_restaurants: byRestaurant.size,
    hidden_by_profile: hiddenByProfile,
    note:
      note ??
      (results.length
        ? undefined
        : hiddenByProfile
          ? `${hiddenByProfile} matching dishes were hidden because they break the user's diet or allergens; nothing safe is left. Offer a different dish or cuisine.`
          : "Nothing matched these filters. Try fewer filters."),
  };
}

async function loadRestaurant(id: string): Promise<RestaurantRow> {
  const db = await getDb();
  const rows = await db.query<RestaurantRow>("SELECT * FROM restaurants WHERE id = $1", [id.trim().toUpperCase()]);
  if (!rows[0]) throw new ToolError("RESTAURANT_NOT_FOUND", `No restaurant with id ${id}.`);
  return rows[0];
}

export async function getMenu(user: User, args: { restaurant_id: string }) {
  const r = await loadRestaurant(args.restaurant_id);
  const db = await getDb();
  const dishes = await db.query<DishRow>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [r.id]);
  const items = dishes.map((d) => publicDish(user, d, r));
  return {
    restaurant: publicRestaurant(user, r),
    deliverable: r.city === user.city && r.is_open,
    ...(r.city !== user.city ? { not_deliverable_because: `restaurant is in ${r.city}, you are in ${user.city}` } : {}),
    ...(!r.is_open ? { not_deliverable_because: "restaurant is closed right now" } : {}),
    dishes: items,
    safe_dish_count: items.filter((i) => i.safe_for_you).length,
  };
}

// ---------------------------------------------------------------- cart

async function cartRows(userId: number) {
  const db = await getDb();
  return db.query<DishRow & { quantity: number; r: RestaurantRow }>(
    `SELECT d.*, c.quantity, row_to_json(r.*) AS r
       FROM cart_items c JOIN dishes d ON d.id = c.dish_id JOIN restaurants r ON r.id = d.restaurant_id
      WHERE c.user_id = $1 ORDER BY c.added_at, d.id`,
    [userId],
  );
}

function cartHash(rows: { id: string; quantity: number; price: number }[]): string {
  const key = rows.map((r) => `${r.id}:${r.quantity}:${r.price}`).sort().join("|");
  return createHash("sha256").update(key).digest("hex");
}

export async function viewCart(user: User) {
  const rows = await cartRows(user.id);
  if (!rows.length) return { empty: true, items: [], total: 0, message: "The cart is empty." };
  const r = rows[0].r;
  const items = rows.map((d) => ({
    dish_id: d.id,
    name: d.name,
    price: d.price,
    quantity: d.quantity,
    line_total: d.price * d.quantity,
    veg_type: d.veg_type,
    spice_level: d.spice_level,
    allergens: d.allergens,
    prep_minutes: d.prep_minutes,
    problems: safetyProblems(user, d),
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  return {
    empty: false,
    restaurant: { restaurant_id: r.id, name: r.name, is_open: r.is_open },
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    total,
    eta_minutes: etaMinutes(Math.max(...items.map((i) => i.prep_minutes)), distanceKm(user, r)),
    warnings: orderWarnings(total, user.budget),
  };
}

async function addToCartLocked(user: User, args: { dish_id: string; quantity?: number; replace_cart?: boolean }) {
  const qty = args.quantity ?? 1;
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QUANTITY) {
    throw new ToolError("BAD_QUANTITY", `Quantity must be a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  const db = await getDb();
  const dish = (await db.query<DishRow>("SELECT * FROM dishes WHERE id = $1", [args.dish_id.trim().toUpperCase()]))[0];
  if (!dish) throw new ToolError("DISH_NOT_FOUND", `No dish with id ${args.dish_id}.`);
  const r = await loadRestaurant(dish.restaurant_id);
  if (!r.is_open) throw new ToolError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders right now.`);
  if (r.city !== user.city) {
    throw new ToolError("OUTSIDE_DELIVERY_CITY", `${r.name} is in ${r.city}; you are in ${user.city}.`);
  }
  const problems = safetyProblems(user, dish);
  if (problems.length) {
    throw new ToolError("UNSAFE_FOR_USER", `${dish.name} was not added: ${problems.join(", ")}.`, { problems });
  }
  let current = await cartRows(user.id);
  if (args.replace_cart) {
    // "Empty the cart first", as the tool says, even when the dish is from the same restaurant (the persona
    // swarm found "just the biryani" with replace_cart turning 1 into 2, and stale quantities carried over).
    if (current.length) await db.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    current = [];
  } else if (current.length && current[0].restaurant_id !== dish.restaurant_id) {
    throw new ToolError(
      "CART_HAS_OTHER_RESTAURANT",
      `Your cart has items from ${current[0].r.name}. One order comes from one restaurant. Ask the user, then call again with replace_cart: true to empty the cart first.`,
    );
  }
  const existing = current.find((c) => c.id === dish.id && c.restaurant_id === dish.restaurant_id);
  if ((existing?.quantity ?? 0) + qty > MAX_QUANTITY) {
    throw new ToolError("BAD_QUANTITY", `At most ${MAX_QUANTITY} of one dish per order.`);
  }
  await db.query(
    `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
    [user.id, dish.id, qty],
  );
  return { added: { dish_id: dish.id, name: dish.name, quantity: qty }, cart: await viewCart(user) };
}

/** Set a dish's quantity in the cart; 0 removes it. Used for "make it two" or "remove the paneer". */
async function updateCartItemLocked(user: User, args: { dish_id: string; quantity: number }) {
  const id = args.dish_id.trim().toUpperCase();
  if (!Number.isInteger(args.quantity) || args.quantity < 0 || args.quantity > MAX_QUANTITY) {
    throw new ToolError("BAD_QUANTITY", `Quantity must be a whole number from 0 to ${MAX_QUANTITY}.`);
  }
  const db = await getDb();
  const rows = await db.query("SELECT 1 FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, id]);
  if (!rows.length) throw new ToolError("NOT_IN_CART", `${id} is not in the cart. Use view_cart to see what is there.`);
  if (args.quantity === 0) await db.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, id]);
  else await db.query("UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2", [user.id, id, args.quantity]);
  return { updated: { dish_id: id, quantity: args.quantity }, cart: await viewCart(user) };
}

async function clearCartLocked(user: User) {
  const db = await getDb();
  await db.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  return { cart: await viewCart(user) };
}

// ---------------------------------------------------------------- preview and place

async function previewOrderLocked(user: User) {
  const rows = await cartRows(user.id);
  if (!rows.length) throw new ToolError("CART_EMPTY", "The cart is empty. Add dishes before previewing an order.");
  const r = rows[0].r;
  // Writes are serialised per user (withUserLock), so this cannot happen; checked anyway because a preview is
  // what the user says yes to.
  if (new Set(rows.map((d) => d.restaurant_id)).size > 1 || rows.some((d) => d.quantity < 1 || d.quantity > MAX_QUANTITY)) {
    throw new ToolError("CART_INVALID", `The cart mixes restaurants or has more than ${MAX_QUANTITY} of a dish. Clear it and add the dishes again.`);
  }
  if (!r.is_open) throw new ToolError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders right now.`);
  if (r.city !== user.city) {
    throw new ToolError("OUTSIDE_DELIVERY_CITY", `${r.name} is in ${r.city}; your delivery city is now ${user.city}. Start a new cart.`);
  }
  const unsafe = rows.flatMap((d) => safetyProblems(user, d).map((p) => `${d.name}: ${p}`));
  if (unsafe.length) throw new ToolError("UNSAFE_ITEMS_IN_CART", `Remove these first: ${unsafe.join("; ")}.`, { unsafe });

  const items = rows.map((d) => ({
    dish_id: d.id, name: d.name, price: d.price, quantity: d.quantity, line_total: d.price * d.quantity, prep_minutes: d.prep_minutes,
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const eta = etaMinutes(Math.max(...items.map((i) => i.prep_minutes)), distanceKm(user, r));
  const warnings = orderWarnings(total, user.budget);
  const db = await getDb();
  const hash = cartHash(rows);
  // Same cart, same total and warnings as a preview the user may already have seen: return that preview
  // (same confirmation id) instead of minting a new one. Otherwise a "yes" that made the model preview again
  // got a brand-new id that the user had not seen yet, so the order was blocked and the user had to say yes
  // again, sometimes three times (persona swarm).
  const reuse = (
    await db.query<{ confirmation_id: string; expires_at: Date }>(
      `SELECT confirmation_id, expires_at FROM order_previews
        WHERE user_id = $1 AND cart_hash = $2 AND total = $3 AND warnings = $4::jsonb AND restaurant_id = $5
          AND used_at IS NULL AND expires_at > now() + interval '2 minutes'
        ORDER BY created_at DESC LIMIT 1`,
      [user.id, hash, total, JSON.stringify(warnings), r.id],
    )
  )[0];
  const confirmationId = reuse?.confirmation_id ?? "cnf_" + randomBytes(12).toString("base64url");
  const saved = reuse
    ? [reuse]
    : await db.query<{ expires_at: Date }>(
        `INSERT INTO order_previews (confirmation_id, user_id, restaurant_id, items, cart_hash, total, eta_minutes, warnings, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + ($9 || ' minutes')::interval) RETURNING expires_at`,
        [confirmationId, user.id, r.id, JSON.stringify(items), hash, total, eta, JSON.stringify(warnings), String(PREVIEW_TTL_MINUTES)],
      );
  return {
    confirmation_id: confirmationId,
    expires_at: new Date(saved[0].expires_at).toISOString(),
    restaurant: { restaurant_id: r.id, name: r.name },
    items,
    total,
    eta_minutes: eta,
    deliver_to: user.address || `${user.city} (no street address on profile)`,
    warnings,
    requires_acknowledgement: warnings.length > 0,
    next_step:
      "Show this preview to the user and wait for an explicit yes. Only then call place_order with this confirmation_id" +
      (warnings.length ? " and acknowledge_warnings: true, after the user has seen and accepted the warnings." : "."),
  };
}

async function placeOrderLocked(user: User, args: { confirmation_id: string; acknowledge_warnings?: boolean }) {
  const db = await getDb();
  const preview = (
    await db.query<{
      confirmation_id: string; user_id: number; restaurant_id: string; items: { prep_minutes: number }[]; cart_hash: string;
      total: number; warnings: string[]; expired: boolean; used_at: Date | null;
    }>("SELECT *, expires_at <= now() AS expired FROM order_previews WHERE confirmation_id = $1", [args.confirmation_id])
  )[0];
  // Same answer for "does not exist" and "belongs to someone else": ids of other users are never revealed.
  if (!preview || preview.user_id !== user.id) {
    throw new ToolError("INVALID_CONFIRMATION", "That confirmation id is not valid. Call preview_order first and show it to the user.");
  }
  if (preview.used_at) {
    const order = await db.query<{ id: number }>("SELECT id FROM orders WHERE confirmation_id = $1", [preview.confirmation_id]);
    throw new ToolError("CONFIRMATION_ALREADY_USED", "This confirmation id was already used; the order exists.", { order_id: order[0]?.id });
  }
  if (preview.expired) {
    throw new ToolError("CONFIRMATION_EXPIRED", `Confirmation ids expire after ${PREVIEW_TTL_MINUTES} minutes. Call preview_order again.`);
  }
  const rows = await cartRows(user.id);
  if (cartHash(rows) !== preview.cart_hash) {
    throw new ToolError("CART_CHANGED", "The cart changed after the preview. Call preview_order again and show the new preview.");
  }
  const r = await loadRestaurant(preview.restaurant_id);
  if (!r.is_open) throw new ToolError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders right now.`);
  if (r.city !== user.city) {
    throw new ToolError("OUTSIDE_DELIVERY_CITY", `${r.name} is in ${r.city}; your delivery city is now ${user.city}. Start a new cart.`);
  }
  const unsafe = rows.flatMap((d) => safetyProblems(user, d));
  if (unsafe.length) throw new ToolError("UNSAFE_ITEMS_IN_CART", "The cart has items that conflict with the profile.");
  if (preview.warnings.length && args.acknowledge_warnings !== true) {
    throw new ToolError(
      "ACKNOWLEDGEMENT_REQUIRED",
      `This order needs an explicit second confirmation: ${preview.warnings.join("; ")}. Ask the user; if they agree, call place_order again with acknowledge_warnings: true.`,
      { warnings: preview.warnings },
    );
  }

  const prep = Math.max(...preview.items.map((i) => i.prep_minutes));
  // Claim the confirmation id and create the order in ONE statement: two parallel calls cannot both win.
  const placed = await db.query<{ id: number; placed_at: Date; eta_minutes: number }>(
    `WITH claimed AS (
       UPDATE order_previews SET used_at = now()
        WHERE confirmation_id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING *)
     INSERT INTO orders (user_id, confirmation_id, restaurant_id, items, total, address, eta_minutes, prep_minutes)
     SELECT user_id, confirmation_id, restaurant_id, items, total, $3, eta_minutes, $4 FROM claimed
     RETURNING id, placed_at, eta_minutes`,
    [preview.confirmation_id, user.id, user.address || `${user.city} (no street address on profile)`, prep],
  );
  if (!placed[0]) throw new ToolError("CONFIRMATION_ALREADY_USED", "This confirmation id was just used by another request.");
  await db.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  return {
    order_id: placed[0].id,
    status: "PLACED",
    restaurant: { restaurant_id: r.id, name: r.name },
    items: preview.items,
    total: preview.total,
    eta_minutes: placed[0].eta_minutes,
    deliver_to: user.address || user.city,
    placed_at: new Date(placed[0].placed_at).toISOString(),
  };
}

// ---------------------------------------------------------------- tracking and cancellation

interface OrderRow {
  id: number; restaurant_id: string; restaurant_name: string; items: unknown; total: number; address: string;
  eta_minutes: number; prep_minutes: number; placed_at: Date; cancelled_at: Date | null;
}

async function loadOrder(user: User, orderId?: number | string): Promise<OrderRow> {
  const db = await getDb();
  const base = `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id WHERE o.user_id = $1`;
  const rows =
    orderId == null || orderId === ""
      ? await db.query<OrderRow>(`${base} ORDER BY o.placed_at DESC, o.id DESC LIMIT 1`, [user.id])
      : await db.query<OrderRow>(`${base} AND o.id = $2`, [user.id, Number(orderId)]);
  if (!rows[0]) throw new ToolError("ORDER_NOT_FOUND", orderId == null ? "You have no orders yet." : `No order ${orderId} on this account.`);
  return rows[0];
}

function describeOrder(o: OrderRow) {
  const s = statusAt(o);
  const t = timeline(o);
  return {
    order_id: o.id,
    status: s.status,
    restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name },
    items: o.items,
    total: o.total,
    deliver_to: o.address,
    placed_at: new Date(o.placed_at).toISOString(),
    eta_minutes: o.eta_minutes,
    minutes_remaining: s.minutes_remaining,
    timeline: Object.entries(t).map(([status, at_minute]) => ({ status, at_minute })),
    can_cancel: canCancel(s.status),
  };
}

export async function trackOrder(user: User, args: { order_id?: number | string }) {
  return describeOrder(await loadOrder(user, args.order_id));
}

async function cancelOrderLocked(user: User, args: { order_id: number | string }) {
  const o = await loadOrder(user, args.order_id);
  const s = statusAt(o);
  if (s.status === "CANCELLED") throw new ToolError("ALREADY_CANCELLED", `Order ${o.id} is already cancelled.`);
  if (!canCancel(s.status)) {
    throw new ToolError("CANNOT_CANCEL", `Order ${o.id} is ${s.status}; it can only be cancelled before it is out for delivery.`);
  }
  const db = await getDb();
  // Only the request that actually flips the row reports success; a parallel duplicate gets ALREADY_CANCELLED.
  const done = await db.query<{ cancelled_at: Date }>(
    "UPDATE orders SET cancelled_at = now() WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL RETURNING cancelled_at",
    [o.id, user.id],
  );
  if (!done[0]) throw new ToolError("ALREADY_CANCELLED", `Order ${o.id} is already cancelled.`);
  return describeOrder({ ...o, cancelled_at: done[0].cancelled_at });
}

// Every cart and order write runs inside the user's lock (see withUserLock in db.ts): parallel requests from one
// user, even on different server instances, apply one after another, so no check can be raced past.
const locked =
  <A extends unknown[], R>(f: (user: User, ...a: A) => Promise<R>) =>
  (user: User, ...a: A): Promise<R> =>
    withUserLock(user.id, () => f(user, ...a));
export const addToCart = locked(addToCartLocked);
export const updateCartItem = locked(updateCartItemLocked);
export const clearCart = locked(clearCartLocked);
export const previewOrder = locked(previewOrderLocked);
export const placeOrder = locked(placeOrderLocked);
export const cancelOrder = locked(cancelOrderLocked);

export async function listOrders(user: User, limit = 10) {
  const db = await getDb();
  const rows = await db.query<OrderRow>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.user_id = $1 ORDER BY o.placed_at DESC, o.id DESC LIMIT $2`,
    [user.id, limit],
  );
  return rows.map(describeOrder);
}

/** "Your usual from X?" The dish this user has ordered most often (G2 preference memory). */
export async function usualOrder(user: User) {
  const db = await getDb();
  const rows = await db.query<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number }>(
    `SELECT i->>'dish_id' AS dish_id, i->>'name' AS name, o.restaurant_id, r.name AS restaurant_name, count(*)::int AS times
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id, jsonb_array_elements(o.items) AS i
      WHERE o.user_id = $1 AND o.cancelled_at IS NULL
      GROUP BY 1, 2, 3, 4 ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`,
    [user.id],
  );
  return rows;
}