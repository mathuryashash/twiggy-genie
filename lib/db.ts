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
  /** Run fn on one connection inside BEGIN/COMMIT (ROLLBACK on error). */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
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
    const pool = new Pool({ connectionString: url, max: 3, ssl: local ? undefined : { rejectUnauthorized: true } });
    const wrap = (q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }): Omit<Db, "tx"> => ({
      query: async (sql, params = []) => (await q.query(sql, params)).rows,
      exec: async (sql) => void (await q.query(sql)),
    });
    return {
      ...wrap(pool),
      tx: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const inner: Db = { ...wrap(client), tx: (f) => f(inner) };
          const result = await fn(inner);
          await client.query("COMMIT");
          return result;
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
    };
  }
  // On Vercel the filesystem is read-only and every instance would get its own database:
  // refuse to start rather than silently lose carts and orders.
  if (process.env.VERCEL || process.env.REQUIRE_DATABASE_URL === "1") {
    throw new Error("DATABASE_URL is not set. Production needs a real Postgres (see README, 'Deploy').");
  }
  return createPglite(process.env.PGLITE_DIR ?? path.join(process.cwd(), ".pglite"));
}

/** dataDir undefined = in-memory database (used by tests). */
export async function createPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  const wrap = (q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>; exec: (sql: string) => Promise<unknown> }) => ({
    query: async (sql: string, params: unknown[] = []) => (await q.query(sql, params)).rows as any[],
    exec: async (sql: string) => void (await q.exec(sql)),
  });
  const db: Db = {
    ...wrap(pg),
    tx: (fn) => pg.transaction(async (t) => {
      const inner: Db = { ...wrap(t), tx: (f) => f(inner) };
      return fn(inner);
    }),
  };
  return db;
}

const SEED_LOCK = 7_402_026; // any constant: serialises setup across instances starting at the same time

/** Create or update the tables (idempotent), and load the dataset if it isn't fully there.
 *  Runs once per server instance, inside one transaction holding an advisory lock, so two cold
 *  instances can't race and a failed seed leaves nothing half-loaded. */
export async function ensureSeeded(db: Db) {
  await db.tx(async (t) => {
    await t.query("SELECT pg_advisory_xact_lock($1)", [SEED_LOCK]);
    await t.exec(readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf8"));
    const [{ n }] = await t.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
    if (n >= 3000) return;
    const restaurants = readFileSync(path.join(process.cwd(), "data", "restaurants.json"), "utf8");
    const dishes = readFileSync(path.join(process.cwd(), "data", "dishes.json"), "utf8");
    // json_populate_recordset maps each JSON object onto the table's columns in one statement.
    await t.query(
      "INSERT INTO restaurants SELECT * FROM json_populate_recordset(NULL::restaurants, $1::json) ON CONFLICT (id) DO NOTHING",
      [restaurants],
    );
    await t.query(
      "INSERT INTO dishes SELECT * FROM json_populate_recordset(NULL::dishes, $1::json) ON CONFLICT (id) DO NOTHING",
      [dishes],
    );
    // Two demo accounts so judges can log in without signing up (password "twiggy-demo", listed in the README).
    await t.query(
      `INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget) VALUES
         ('priya@twiggy.demo', $1, 'Priya', '12 MG Road, Bengaluru', 'Bengaluru', 12.9716, 77.5946, 'veg', '{peanut}', 500),
         ('arjun@twiggy.demo', $1, 'Arjun', '7 Carter Road, Bandra, Mumbai', 'Mumbai', 19.076, 72.8777, 'nonveg', '{shellfish}', 800)
       ON CONFLICT (email) DO NOTHING`,
      [DEMO_PASSWORD_HASH],
    );
  });
}

/** scrypt hash of "twiggy-demo" (the published demo password). Also used as the dummy hash that keeps
 *  login timing the same for unknown emails. */
export const DEMO_PASSWORD_HASH =
  "scrypt$7bb8541a6aa4b27f6f35e7d8533e2461$956bee07637a49dadd7e098cadf61a849d2793829700685481e566e46c1dfe5b";
