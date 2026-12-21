// Test helpers: a fresh in-memory Postgres (PGlite) with the real schema and dataset.
import { createPglite, ensureSeeded, setDbForTests, type Db } from "@/lib/db";
import { createEvalUser } from "@/lib/users";
import { issueToken } from "@/lib/auth";
import type { Diet } from "@/lib/policy";

export async function freshDb(): Promise<Db> {
  const db = await createPglite();
  await ensureSeeded(db);
  setDbForTests(db);
  return db;
}

export async function makeUser(profile: { diet: Diet; allergens?: string[]; city: string; budget?: number }) {
  const user = await createEvalUser({ diet: profile.diet, allergens: profile.allergens ?? [], city: profile.city, budget: profile.budget ?? 500 });
  const token = await issueToken(user.id, "mcp", 1, "test");
  return { user, token };
}
