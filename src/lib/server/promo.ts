// Server-only: promo code rules for online checkout (table public.coupons).
// A code is used once per order. Uses are counted from orders that are not
// cancelled, so an unpaid KHQR order that expires gives its use back.
import type { SupabaseClient } from "@supabase/supabase-js";

export type PromoType = "percent" | "fixed";

export interface PromoCoupon {
  id: string;
  code: string;
  type: PromoType;
  value: number;
  minOrder: number;
  maxUses: number | null;
  active: boolean;
  expiresAt: string | null;
}

export interface PromoResult {
  code: string;
  discount: number;
  /** e.g. "10% off" or "$5 off". */
  label: string;
}

/** Customer-facing error; safe to show as is. */
export class PromoError extends Error {}

export const normalisePromoCode = (code: string) => code.trim().toUpperCase().replace(/\s+/g, "");

const round2 = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => `$${value.toFixed(2)}`;

export function promoLabel(coupon: Pick<PromoCoupon, "type" | "value">): string {
  return coupon.type === "percent"
    ? `${Number(coupon.value)}% off`
    : `${money(Number(coupon.value))} off`;
}

/** Discount in cents, never more than the subtotal. */
export function promoDiscount(
  coupon: Pick<PromoCoupon, "type" | "value">,
  subtotal: number,
): number {
  const raw =
    coupon.type === "percent" ? (subtotal * Number(coupon.value)) / 100 : Number(coupon.value);
  return round2(Math.min(Math.max(raw, 0), Math.max(subtotal, 0)));
}

/** Check a code against the cart subtotal. Throws PromoError with the reason. */
export async function evaluatePromo(
  supabase: SupabaseClient,
  rawCode: string,
  subtotal: number,
): Promise<PromoResult> {
  const code = normalisePromoCode(rawCode);
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new PromoError("This promo code doesn't exist");

  const { data, error } = await supabase
    .from("coupons")
    .select("id, code, type, value, min_order, max_uses, active, expires_at")
    .ilike("code", code)
    .maybeSingle();
  if (error) {
    console.error("[promo] lookup failed:", error.message);
    throw new PromoError("Promo codes are not available right now");
  }
  if (!data || !data.active) throw new PromoError("This promo code doesn't exist");

  const coupon: PromoCoupon = {
    id: data.id,
    code: data.code,
    type: data.type,
    value: Number(data.value),
    minOrder: Number(data.min_order) || 0,
    maxUses: data.max_uses,
    active: data.active,
    expiresAt: data.expires_at,
  };

  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()) {
    throw new PromoError("This promo code has ended");
  }
  if (subtotal + 0.0001 < coupon.minOrder) {
    throw new PromoError(`Spend ${money(coupon.minOrder)} or more to use ${coupon.code}`);
  }
  if (coupon.maxUses !== null) {
    const { count, error: countError } = await supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("promo_code", coupon.code)
      .neq("status", "cancelled");
    if (countError) throw new PromoError("Promo codes are not available right now");
    if ((count ?? 0) >= coupon.maxUses) throw new PromoError("This promo code has been used up");
  }

  return {
    code: coupon.code,
    discount: promoDiscount(coupon, subtotal),
    label: promoLabel(coupon),
  };
}
