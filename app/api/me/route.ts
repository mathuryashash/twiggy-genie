// GET /api/me = profile, PUT /api/me = update profile (diet, allergens, budget, address, city).
import { json, publicUser, readJson, requireUser, zodIssues } from "@/lib/http";
import { ProfileInput, updateProfile } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  return json({ user: publicUser(auth.user) });
}

export async function PUT(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const parsed = ProfileInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Please fix these fields", issues: zodIssues(parsed.error) }, 400);
  return json({ user: publicUser(await updateProfile(auth.user.id, parsed.data)) });
}
