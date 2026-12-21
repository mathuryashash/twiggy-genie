// GET /api/cart: the live cart panel in the Genie page reads this.
import { viewCart } from "@/lib/commerce";
import { json, requireUser } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  return json(await viewCart(auth.user));
}
