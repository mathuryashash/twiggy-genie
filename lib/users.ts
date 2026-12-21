// Creating users and editing profiles. Input is validated with zod at this trust boundary.
import { z } from "zod";
import { getDb } from "./db";
import { CITY_CENTRES, normalizeCity } from "./geo";
import { DIETS, normalizeAllergens } from "./policy";
import { hashPassword, USER_COLUMNS, type User } from "./auth";

const city = z
  .string()
  .min(2)
  .max(40)
  .transform((c, ctx) => {
    const n = normalizeCity(c);
    if (!n) ctx.addIssue({ code: "custom", message: `Twiggy delivers only in ${Object.keys(CITY_CENTRES).join(", ")}` });
    return n ?? "";
  });

// Accepts the four brief values plus common spellings: "Veg", "vegetarian", "non-veg", "Non Vegetarian", "egg".
const DIET_ALIASES: Record<string, string> = {
  vegetarian: "veg", purevegetarian: "veg", pureveg: "veg",
  nonvegetarian: "nonveg", nv: "nonveg",
  egg: "eggetarian", eggitarian: "eggetarian", ovovegetarian: "eggetarian",
};
const diet = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const key = v.toLowerCase().replace(/[-_ ]/g, "");
  return DIET_ALIASES[key] ?? key;
}, z.enum(["veg", "eggetarian", "jain", "nonveg"]));

// A missing or null budget falls back to the default (500) instead of failing.
const budget = (min: number) =>
  z.preprocess((v) => (v === null || v === "" ? undefined : v), z.coerce.number().int().min(min).max(100000).default(500));

export const ProfileInput = z.object({
  name: z.string().max(80).default(""),
  address: z.string().max(200).default(""),
  city,
  diet,
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normalizeAllergens),
  budget: budget(50),
});

/** PUT /api/me: every field optional; fields that are left out keep their current value. */
export const ProfileUpdate = z.object({
  name: z.string().max(80).optional(),
  address: z.string().max(200).optional(),
  city: city.optional(),
  diet: diet.optional(),
  allergens: z.array(z.string().max(40)).max(20).transform(normalizeAllergens).optional(),
  budget: z.coerce.number().int().min(50).max(100000).optional(),
});

export const SignupInput = ProfileInput.extend({
  email: z.string().email().max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(200),
});

/** Body of POST /api/eval/token, exactly as the brief specifies. */
export const EvalProfileInput = z.object({
  diet,
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normalizeAllergens),
  city,
  budget: budget(1),
});

export async function createUser(input: z.infer<typeof SignupInput>): Promise<User> {
  const db = await getDb();
  const c = CITY_CENTRES[input.city];
  const rows = await db.query<User>(
    `INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${USER_COLUMNS}`,
    [input.email, await hashPassword(input.password), input.name, input.address, input.city, c.lat, c.lng,
      input.diet, input.allergens, input.budget],
  );
  return rows[0];
}

export async function createEvalUser(input: z.infer<typeof EvalProfileInput>): Promise<User> {
  const db = await getDb();
  const c = CITY_CENTRES[input.city];
  const rows = await db.query<User>(
    `INSERT INTO users (name, address, city, lat, lng, diet, allergens, budget, is_eval)
     VALUES ('Eval user', $1, $2, $3, $4, $5, $6, $7, true) RETURNING ${USER_COLUMNS}`,
    [`Test address, ${input.city} centre`, input.city, c.lat, c.lng, input.diet, input.allergens, input.budget],
  );
  return rows[0];
}

export async function updateProfile(current: User, patch: z.infer<typeof ProfileUpdate>): Promise<User> {
  const db = await getDb();
  const next = { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as User;
  const c = CITY_CENTRES[next.city];
  // A cart from the old city can't be delivered to the new one.
  if (next.city !== current.city) await db.query("DELETE FROM cart_items WHERE user_id = $1", [current.id]);
  const rows = await db.query<User>(
    `UPDATE users SET name = $2, address = $3, city = $4, lat = $5, lng = $6, diet = $7, allergens = $8, budget = $9
      WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [current.id, next.name, next.address, next.city, c.lat, c.lng, next.diet, next.allergens, next.budget],
  );
  return rows[0];
}

/** Abuse guard for the public eval endpoint: at most N new eval users per minute in total. */
export async function evalUsersLastMinute(): Promise<number> {
  const db = await getDb();
  const rows = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM users WHERE is_eval AND created_at > now() - interval '1 minute'",
  );
  return rows[0].n;
}

export { DIETS };
