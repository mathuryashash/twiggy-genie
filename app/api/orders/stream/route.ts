// GET /api/orders/stream: Server-Sent Events. Pushes order status changes into the chat (G3).
// Sends an event whenever any recent order changes status; closes after ~4 minutes (the browser reconnects).
import { listOrders } from "@/lib/commerce";
import { requireUser } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    async start(controller) {
      const last = new Map<number, string>();
      let ticks = 0;
      const send = async () => {
        ticks++;
        try {
          const orders = await listOrders(auth.user, 5);
          for (const o of orders) {
            if (last.get(o.order_id) !== o.status) {
              last.set(o.order_id, o.status);
              controller.enqueue(encoder.encode(`event: order\ndata: ${JSON.stringify(o)}\n\n`));
            }
          }
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          /* transient DB error: try again next tick */
        }
        if (ticks >= 48) {
          clearInterval(timer);
          controller.close();
        }
      };
      await send();
      timer = setInterval(send, 5000);
    },
    cancel() {
      clearInterval(timer);
    },
  });
  req.signal.addEventListener("abort", () => clearInterval(timer));
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" },
  });
}
