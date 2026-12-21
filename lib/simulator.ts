// Order lifecycle simulator. Status is computed from the clock, never stored, so it cannot get
// stuck and needs no background worker (serverless functions cannot run timers between requests).
//
//   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
//   0 min     1 min       2 min        2 + prep             eta
// SIM_SPEED compresses the timeline for demos (5 = five times faster).

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

export interface OrderTiming {
  placed_at: Date;
  prep_minutes: number;
  eta_minutes: number;
  cancelled_at: Date | null;
}

export function simSpeed(): number {
  const n = Number(process.env.SIM_SPEED ?? "1");
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** Minutes (simulated) at which each status begins. */
export function timeline(o: Pick<OrderTiming, "prep_minutes" | "eta_minutes">) {
  const outAt = Math.min(2 + o.prep_minutes, o.eta_minutes - 1);
  return { PLACED: 0, ACCEPTED: 1, PREPARING: 2, OUT_FOR_DELIVERY: Math.max(outAt, 3), DELIVERED: Math.max(o.eta_minutes, 4) };
}

export function statusAt(o: OrderTiming, now: Date = new Date(), speed = simSpeed()): {
  status: OrderStatus;
  elapsed_minutes: number;
  minutes_remaining: number;
} {
  const elapsed = ((now.getTime() - new Date(o.placed_at).getTime()) / 60000) * speed;
  const t = timeline(o);
  if (o.cancelled_at) return { status: "CANCELLED", elapsed_minutes: round1(elapsed), minutes_remaining: 0 };
  let status: OrderStatus = "PLACED";
  for (const s of STATUSES) if (elapsed >= t[s]) status = s;
  return { status, elapsed_minutes: round1(elapsed), minutes_remaining: Math.max(0, round1(t.DELIVERED - elapsed)) };
}

/** Orders can be cancelled until a rider picks them up. */
export function canCancel(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED" || status === "PREPARING";
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}
