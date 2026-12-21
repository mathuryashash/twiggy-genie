// POST /api/tokens: a signed-in user creates an MCP bearer token for Claude Desktop, Cursor or MCP Inspector.
// The token is shown once; only its hash is stored.
import { issueToken, MCP_TOKEN_DAYS } from "@/lib/auth";
import { json, requireUser } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const token = await issueToken(auth.user.id, "mcp", MCP_TOKEN_DAYS, "connect-page");
  return json({ token, expires_in_days: MCP_TOKEN_DAYS });
}
