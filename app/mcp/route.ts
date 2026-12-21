// POST /mcp (and GET/DELETE for older clients): the Twiggy MCP server over Streamable HTTP.
// Every request needs "Authorization: Bearer <token>"; see README "Get a test token".
import { mcpHandler } from "@/lib/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export { mcpHandler as GET, mcpHandler as POST, mcpHandler as DELETE };
