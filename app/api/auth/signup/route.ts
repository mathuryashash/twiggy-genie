import { issueToken, sessionCookie, SESSION_DAYS } from "@/lib/auth";
import { json, publicUser, readJson, zodIssues } from "@/lib/http";
import { createUser, SignupInput } from "@/lib/users";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const parsed = SignupInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Please fix these fields", issues: zodIssues(parsed.error) }, 400);
  try {
    const user = await createUser(parsed.data);
    const token = await issueToken(user.id, "session", SESSION_DAYS, "web");
    return json({ user: publicUser(user) }, 201, { "set-cookie": sessionCookie(token) });
  } catch (e: any) {
    if (String(e?.message).includes("unique") || e?.code === "23505") return json({ error: "That email already has an account" }, 409);
    throw e;
  }
}
