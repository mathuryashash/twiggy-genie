// Passwords, sessions and MCP bearer tokens. Node's crypto only, no auth library.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { getDb } from "./db";
import type { Diet } from "./policy";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const SESSION_COOKIE = "tg_session";
export const SESSION_DAYS = 7;
export const MCP_TOKEN_DAYS = 90;

export interface User {
  id: number;
  email: string | null;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
}

export const USER_COLUMNS = "id, email, name, address, city, lat, lng, diet, allergens, budget, is_eval";

// ---- passwords: scrypt with a per-user random salt -------------------------------------------
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored?.startsWith("scrypt$")) return false;
  const [, saltHex, hashHex] = stored.split("$");
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

// ---- tokens: random, shown once, stored as SHA-256 ------------------------------------------
export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function issueToken(userId: number, kind: "session" | "mcp", days: number, label = ""): Promise<string> {
  const token = (kind === "mcp" ? "tg_" : "") + randomBytes(32).toString("base64url");
  const db = await getDb();
  await db.query(
    "INSERT INTO auth_tokens (token_hash, user_id, kind, label, expires_at) VALUES ($1, $2, $3, $4, now() + ($5 || ' days')::interval)",
    [sha256(token), userId, kind, label, String(days)],
  );
  return token;
}

/** Look up the user behind a session or MCP token. Expired or unknown tokens return null. */
export async function userForToken(token: string | undefined | null): Promise<User | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const db = await getDb();
  const rows = await db.query<User>(
    `SELECT ${USER_COLUMNS.split(", ").map((c) => "u." + c).join(", ")}
       FROM auth_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

export async function revokeToken(token: string) {
  const db = await getDb();
  await db.query("DELETE FROM auth_tokens WHERE token_hash = $1", [sha256(token)]);
}

/** Who is calling? Browser = session cookie, scripts and MCP clients = Authorization: Bearer. */
export async function userFromRequest(req: Request): Promise<{ user: User; token: string } | null> {
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const cookie = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  // Cookie-authenticated writes must come from our own pages (CSRF defence on top of SameSite=Lax).
  if (!bearer && cookie && !["GET", "HEAD"].includes(req.method) && !sameOrigin(req)) return null;
  const token = bearer ?? cookie;
  const user = await userForToken(token);
  return user && token ? { user, token } : null;
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers and non-browser clients send none
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const allowed = [new URL(req.url).host, req.headers.get("x-forwarded-host"), req.headers.get("host")];
  return allowed.includes(host);
}

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function sessionCookie(token: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}
