import { z } from "zod";
import { DEMO_PASSWORD_HASH, getDb } from "@/lib/db";
import { issueToken, sessionCookie, SESSION_DAYS, USER_COLUMNS, verifyPassword, type User } from "@/lib/auth";
import { json, publicUser, readJson } from "@/lib/http";

export const runtime = "nodejs";

const LoginInput = z.object({ email: z.string().max(120), password: z.string().max(200) });
const MAX_FAILURES = 8; // per email per 15 minutes

export async function POST(req: Request) {
  const parsed = LoginInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Email and password are required" }, 400);
  const email = parsed.data.email.toLowerCase().trim();
  const db = await getDb();

  const [{ n }] = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM login_failures WHERE email = $1 AND at > now() - interval '15 minutes'",
    [email],
  );
  if (n >= MAX_FAILURES) return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);

  const rows = await db.query<User & { password_hash: string }>(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = $1`, [email]);
  const user = rows[0];
  // Unknown emails still pay for one scrypt check, so response time doesn't reveal which emails exist.
  const ok = await verifyPassword(parsed.data.password, user?.password_hash ?? DEMO_PASSWORD_HASH);
  if (!user || !ok) {
    await db.query("INSERT INTO login_failures (email) VALUES ($1)", [email]);
    return json({ error: "Wrong email or password" }, 401);
  }
  await db.query("DELETE FROM login_failures WHERE email = $1", [email]);
  const token = await issueToken(user.id, "session", SESSION_DAYS, "web");
  return json({ user: publicUser(user) }, 200, { "set-cookie": sessionCookie(token) });
}
