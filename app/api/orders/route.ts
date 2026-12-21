// GET /api/orders: recent orders with live status (computed by the simulator).
import { listOrders } from "@/lib/commerce";
import { json, requireUser } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  return json({ orders: await listOrders(auth.user) });
}
