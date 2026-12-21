// One-time database setup for a fresh Postgres (Neon): creates the tables and loads the dataset.
//   DATABASE_URL=postgres://... npm run db:setup
// The app also does this lazily on first request, but running it once before the first deploy avoids
// two cold-start functions racing to seed an empty database.
import { readFileSync, existsSync } from "node:fs";

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^"|"$/g, "");
  }
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Without it the app uses the embedded PGlite database and needs no setup.");
  process.exit(1);
}
const { getDb } = await import("../lib/db");
const db = await getDb();
const [r] = await db.query("SELECT count(*)::int AS n FROM restaurants");
const [d] = await db.query("SELECT count(*)::int AS n FROM dishes");
const [u] = await db.query("SELECT count(*)::int AS n FROM users");
console.log(`Ready: ${r.n} restaurants, ${d.n} dishes, ${u.n} users.`);
process.exit(0);
