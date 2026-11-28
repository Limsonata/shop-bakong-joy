// Pricing for product SETs. Shared by the storefront, the admin form and the
// server (createSecureOrder) so the price a customer sees is the price charged.

export type SetDiscountType = "percent" | "amount";

export interface SetPriceLine {
  /** Normal unit price of the component (variant price if one is chosen). */
  unitPrice: number;
  /** Units of this component in one set. */
  quantity: number;
}

export interface SetPricing {
  /** Sum of the components at their normal price. */
  subtotal: number;
  /** Money taken off (subtotal - total). */
  discount: number;
  /** What one set costs. */
  total: number;
  /** Discounted unit price per line, in the same order as the input lines. */
  unitPrices: number[];
}

const toCents = (value: number) => Math.round(value * 100);

/** Clamp a discount to something valid: 0–100 % or 0–subtotal. */
export function clampDiscount(type: SetDiscountType, value: number, subtotal: number): number {
  const v = Number.isFinite(value) ? Math.max(value, 0) : 0;
  return type === "percent" ? Math.min(v, 100) : Math.min(v, subtotal);
}

/**
 * Price one set and spread the discount over its components in proportion to
 * their normal price. Each order line keeps a whole-cent unit price, and the
 * returned `total` is exactly sum(unitPrices[i] * quantity[i]).
 */
export function priceSet(
  lines: SetPriceLine[],
  discountType: SetDiscountType,
  discountValue: number,
): SetPricing {
  const baseCents = lines.map((l) => Math.max(toCents(l.unitPrice), 0));
  const qty = lines.map((l) => Math.max(Math.round(l.quantity), 1));
  const subtotalCents = baseCents.reduce((sum, c, i) => sum + c * qty[i], 0);

  if (subtotalCents === 0) {
    return { subtotal: 0, discount: 0, total: 0, unitPrices: lines.map(() => 0) };
  }

  const discount = clampDiscount(discountType, discountValue, subtotalCents / 100);
  const discountCents =
    discountType === "percent" ? Math.round((subtotalCents * discount) / 100) : toCents(discount);
  const targetCents = Math.max(subtotalCents - discountCents, 0);

  // Proportional share, rounded down; then hand out leftover cents.
  const ratio = targetCents / subtotalCents;
  const unitCents = baseCents.map((c) => Math.floor(c * ratio));
  let remainder = targetCents - unitCents.reduce((sum, c, i) => sum + c * qty[i], 0);

  // Lines with the smallest quantity first: a cent added to their unit price
  // moves the total by the fewest cents. Never push a line above its normal price.
  const order = lines.map((_, i) => i).sort((a, b) => qty[a] - qty[b]);
  let progressed = true;
  while (remainder > 0 && progressed) {
    progressed = false;
    for (const i of order) {
      if (qty[i] <= remainder && unitCents[i] < baseCents[i]) {
        unitCents[i] += 1;
        remainder -= qty[i];
        progressed = true;
      }
    }
  }

  const totalCents = unitCents.reduce((sum, c, i) => sum + c * qty[i], 0);
  return {
    subtotal: subtotalCents / 100,
    discount: (subtotalCents - totalCents) / 100,
    total: totalCents / 100,
    unitPrices: unitCents.map((c) => c / 100),
  };
}

/** Short label for a discount, e.g. "20% off" or "$5.00 off". */
export function discountLabel(type: SetDiscountType, value: number, currency = "USD"): string {
  if (!value) return "";
  if (type === "percent") return `${Number(value.toFixed(2))}% off`;
  return `${currency === "USD" ? "$" : `${currency} `}${value.toFixed(2)} off`;
}

/** "$12.50" for USD, "KHR 50000.00" otherwise — matches ProductCard's style. */
export function formatSetMoney(amount: number, currency: string): string {
  return currency === "USD" ? `$${amount.toFixed(2)}` : `${currency} ${amount.toFixed(2)}`;
}
