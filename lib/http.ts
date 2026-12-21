// Small helpers shared by the API routes.
import { userFromRequest, type User } from "./auth";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

/** Resolve the caller or produce a 401 response. */
export async function requireUser(req: Request): Promise<{ user: User; token: string } | Response> {
  const auth = await userFromRequest(req);
  return auth ?? json({ error: "Not signed in" }, 401);
}

export function zodIssues(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  return error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`);
}

/** Same public shape of a user everywhere (never includes the password hash). */
export function publicUser(u: User) {
  return { id: u.id, email: u.email, name: u.name, address: u.address, city: u.city, diet: u.diet, allergens: u.allergens, budget: u.budget };
}
