/** Stock receipts: one supplier shipment with many items and ONE delivery fee. */
import { round2 } from "./types";

/** How the delivery fee is shared between the items of a shipment. */
export type DeliveryAllocation = "value" | "quantity";

export interface ReceiptLineInput {
  /** Existing stock item to restock; null creates a new stock item. */
  stockItemId: string | null;
  quantity: number;
  /** Goods price per unit, before any delivery. */
  unitCost: number;
  name?: string;
  category?: string;
  size?: string;
  color?: string;
  price?: number;
}

export interface StockReceiptInput {
  lines: ReceiptLineInput[];
  deliveryFee: number;
  allocation: DeliveryAllocation;
  supplierId?: string | null;
  supplier?: string;
  /** Post goods + delivery to the cash book as one Inventory expense. */
  postExpense: boolean;
}

export interface StockReceiptResult {
  code: string;
  itemsCount: number;
  unitsCount: number;
  goodsTotal: number;
  deliveryFee: number;
  expensePosted: boolean;
}

export interface DeliveryShare {
  /** This line's whole share of the delivery fee. */
  share: number;
  /** Goods cost per unit + share per unit (what the stock now costs you). */
  landedUnitCost: number;
}

/**
 * Share one delivery fee across the lines. Shares are rounded to cents and the
 * rounding leftover goes on the biggest line, so they always add up to the fee.
 * "value" falls back to quantity when every line is free (nothing to weigh by).
 * Mirrors public.record_stock_receipt in the database.
 */
export function allocateDelivery(
  lines: Pick<ReceiptLineInput, "quantity" | "unitCost">[],
  deliveryFee: number,
  allocation: DeliveryAllocation,
): { mode: DeliveryAllocation; shares: DeliveryShare[] } {
  const fee = Math.max(Number.isFinite(deliveryFee) ? deliveryFee : 0, 0);
  const goods = lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);
  const mode: DeliveryAllocation = allocation === "value" && goods > 0 ? "value" : "quantity";
  const basis = lines.map((line) =>
    mode === "value" ? line.quantity * line.unitCost : line.quantity,
  );
  const basisSum = basis.reduce((sum, value) => sum + value, 0);

  const shares = basis.map((value) => (basisSum > 0 ? round2((fee * value) / basisSum) : 0));
  if (shares.length > 0 && basisSum > 0) {
    let biggest = 0;
    basis.forEach((value, index) => {
      if (value > basis[biggest]) biggest = index;
    });
    shares[biggest] = round2(shares[biggest] + (round2(fee) - shares.reduce((a, b) => a + b, 0)));
  }

  return {
    mode,
    shares: lines.map((line, index) => ({
      share: shares[index],
      landedUnitCost: line.quantity > 0 ? line.unitCost + shares[index] / line.quantity : 0,
    })),
  };
}
