// POST /api/chat  {"messages": [{"role": "user"|"assistant", "text": "..."}]}
// Streams Genie's turn as newline-delimited JSON events (text deltas, tool calls, results, cart, done).
// Auth: the website session cookie, or "Authorization: Bearer <MCP token>" (used by the eval script).
import { z } from "zod";
import { runGenie, type AgentEvent } from "@/lib/agent";
import { json, readJson, requireUser, zodIssues } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) }))
    .min(1)
    .max(40)
    .refine((m) => m[m.length - 1].role === "user", "The last message must be from the user"),
});

export async function POST(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Bad request", issues: zodIssues(parsed.error) }, 400);

  const encoder = new TextEncoder();
  const history = parsed.data.messages.slice(-20);
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: AgentEvent) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      try {
        for await (const event of runGenie({ user: auth.user, token: auth.token, history, signal: req.signal })) {
          send(event);
          if (event.type === "done") {
            console.log(JSON.stringify({ at: "genie_turn", user: auth.user.id, ...event }));
          }
        }
      } catch (e: any) {
        send({ type: "error", message: e?.message ?? "Something went wrong" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache, no-transform" } });
}
