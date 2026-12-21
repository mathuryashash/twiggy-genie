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

const diet = z.preprocess((v) => (typeof v === "string" ? v.toLowerCase().replace(/[-_ ]/g, "") : v),
  z.enum(["veg", "eggetarian", "jain", "nonveg"]));

export const ProfileInput = z.object({
  name: z.string().max(80).default(""),
  address: z.string().max(200).default(""),
  city,
  diet,
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normalizeAllergens),
  budget: z.coerce.number().int().min(50).max(100000).default(500),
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
  budget: z.coerce.number().int().min(1).max(100000).default(500),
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

export async function updateProfile(userId: number, input: z.infer<typeof ProfileInput>): Promise<User> {
  const db = await getDb();
  const c = CITY_CENTRES[input.city];
  const rows = await db.query<User>(
    `UPDATE users SET name = $2, address = $3, city = $4, lat = $5, lng = $6, diet = $7, allergens = $8, budget = $9
      WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [userId, input.name, input.address, input.city, c.lat, c.lng, input.diet, input.allergens, input.budget],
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
