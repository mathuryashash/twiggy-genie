// POST /api/eval/token  {"diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...], "city": "...", "budget": 500}
// Creates a fresh user with that profile and returns {"token": "..."}, usable as the MCP bearer token.
import { issueToken, MCP_TOKEN_DAYS } from "@/lib/auth";
import { json, readJson, zodIssues } from "@/lib/http";
import { createEvalUser, EvalProfileInput, evalUsersLastMinute } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Abuse guard only: high enough that a test harness creating a user per task never hits it.
const MAX_EVAL_USERS_PER_MINUTE = 600;

export async function POST(req: Request) {
  const parsed = EvalProfileInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Invalid profile", issues: zodIssues(parsed.error) }, 400);
  if ((await evalUsersLastMinute()) >= MAX_EVAL_USERS_PER_MINUTE) {
    return json({ error: "Too many test users created in the last minute. Try again shortly." }, 429);
  }
  const user = await createEvalUser(parsed.data);
  const token = await issueToken(user.id, "mcp", MCP_TOKEN_DAYS, "eval");
  return json({ token });
}
