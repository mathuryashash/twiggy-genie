// Database access. One tiny interface, two engines:
//  - DATABASE_URL set  -> real Postgres through `pg` (Neon in production)
//  - DATABASE_URL empty -> PGlite, a WASM build of Postgres (local dev and tests)
// Both speak the same SQL, so every query in the app runs unchanged on either.
import { readFileSync } from "node:fs";
import path from "node:path";

export type Row = Record<string, any>;

export interface Db {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>; // multi-statement SQL without parameters
}

let current: Promise<Db> | null = null;

export function getDb(): Promise<Db> {
  if (!current) current = connect().then(async (db) => (await ensureSeeded(db), db));
  // A failed connection must not be cached forever.
  current.catch(() => (current = null));
  return current;
}

/** Tests inject a fresh in-memory database here. */
export function setDbForTests(db: Db | null) {
  current = db ? Promise.resolve(db) : null;
}

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const local = /localhost|127\.0\.0\.1/.test(url);
    const pool = new Pool({ connectionString: url, max: 3, ssl: local ? undefined : { rejectUnauthorized: false } });
    return {
      query: async (sql, params = []) => (await pool.query(sql, params)).rows,
      exec: async (sql) => void (await pool.query(sql)),
    };
  }
  return createPglite(process.env.PGLITE_DIR ?? path.join(process.cwd(), ".pglite"));
}

/** dataDir undefined = in-memory database (used by tests). */
export async function createPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  return {
    query: async (sql, params = []) => (await pg.query(sql, params)).rows as any[],
    exec: async (sql) => void (await pg.exec(sql)),
  };
}

/** Create tables and load the dataset the first time we see an empty database. */
export async function ensureSeeded(db: Db) {
  let count = 0;
  try {
    const rows = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM restaurants");
    count = rows[0]?.n ?? 0;
  } catch {
    count = 0; // table does not exist yet
  }
  if (count > 0) return;
  await db.exec(readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf8"));
  const restaurants = readFileSync(path.join(process.cwd(), "data", "restaurants.json"), "utf8");
  const dishes = readFileSync(path.join(process.cwd(), "data", "dishes.json"), "utf8");
  // json_populate_recordset maps each JSON object onto the table's columns in one statement.
  await db.query(
    "INSERT INTO restaurants SELECT * FROM json_populate_recordset(NULL::restaurants, $1::json) ON CONFLICT (id) DO NOTHING",
    [restaurants],
  );
  await db.query(
    "INSERT INTO dishes SELECT * FROM json_populate_recordset(NULL::dishes, $1::json) ON CONFLICT (id) DO NOTHING",
    [dishes],
  );
  // Two demo accounts so judges can log in without signing up (password "twiggy-demo", listed in the README).
  const demoHash = "scrypt$7bb8541a6aa4b27f6f35e7d8533e2461$956bee07637a49dadd7e098cadf61a849d2793829700685481e566e46c1dfe5b";
  await db.query(
    `INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget) VALUES
       ('priya@twiggy.demo', $1, 'Priya', '12 MG Road, Bengaluru', 'Bengaluru', 12.9716, 77.5946, 'veg', '{peanut}', 500),
       ('arjun@twiggy.demo', $1, 'Arjun', '7 Carter Road, Bandra, Mumbai', 'Mumbai', 19.076, 72.8777, 'nonveg', '{shellfish}', 800)
     ON CONFLICT (email) DO NOTHING`,
    [demoHash],
  );
}
