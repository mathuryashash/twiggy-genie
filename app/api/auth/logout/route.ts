import { clearSessionCookie, readCookie, revokeToken, SESSION_COOKIE } from "@/lib/auth";
import { json } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const token = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  if (token) await revokeToken(token);
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
}
