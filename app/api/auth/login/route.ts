import { z } from "zod";
import { getDb } from "@/lib/db";
import { issueToken, sessionCookie, SESSION_DAYS, USER_COLUMNS, verifyPassword, type User } from "@/lib/auth";
import { json, publicUser, readJson } from "@/lib/http";

export const runtime = "nodejs";

const LoginInput = z.object({ email: z.string().max(120), password: z.string().max(200) });

export async function POST(req: Request) {
  const parsed = LoginInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Email and password are required" }, 400);
  const db = await getDb();
  const rows = await db.query<User & { password_hash: string }>(
    `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = $1`,
    [parsed.data.email.toLowerCase().trim()],
  );
  const user = rows[0];
  // Same message for unknown email and wrong password.
  if (!user || !(await verifyPassword(parsed.data.password, user.password_hash))) {
    return json({ error: "Wrong email or password" }, 401);
  }
  const token = await issueToken(user.id, "session", SESSION_DAYS, "web");
  return json({ user: publicUser(user) }, 200, { "set-cookie": sessionCookie(token) });
}
