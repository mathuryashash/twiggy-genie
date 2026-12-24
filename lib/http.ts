// Small helpers shared by the API routes.
import { userFromRequest, type User } from "./auth";
import { isTransientDbError } from "./db";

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

/** Resolve the caller or produce a 401 response (503 if the database is briefly unreachable: the
 *  session is probably fine, and a 401 would make the page log the user out). */
export async function requireUser(req: Request): Promise<{ user: User; token: string } | Response> {
  let auth: Awaited<ReturnType<typeof userFromRequest>>;
  try {
    auth = await userFromRequest(req);
  } catch (e) {
    if (!isTransientDbError(e)) throw e;
    return json({ error: "The service is briefly unavailable. Try again in a few seconds." }, 503, { "retry-after": "3" });
  }
  return auth ?? json({ error: "Not signed in" }, 401);
}

export function zodIssues(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  return error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`);
}

/** Same public shape of a user everywhere (never includes the password hash). */
export function publicUser(u: User) {
  return { id: u.id, email: u.email, name: u.name, address: u.address, city: u.city, diet: u.diet, allergens: u.allergens, budget: u.budget };
}
