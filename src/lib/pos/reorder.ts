/**
 * Reorder suggestions, per stock row (size/colour), from recent sales.
 *
 *   sales per day  = units sold in the last `periodDays` ÷ periodDays
 *   target         = sales per day × (supplier lead time + cover days),
 *                    and always more than the low-stock alert level
 *   suggested      = target − units left
 *
 * A row is listed when it is at or below its alert level, or when what is
 * left will run out before a new order could arrive (lead time).
 * Archived rows, and rows that never received stock, are skipped.
 */
import { stockLeft, type StockItem } from "./types";

export type ReorderReason = "sold_out" | "low" | "runs_out";

export interface ReorderLine {
  item: StockItem;
  left: number;
  soldInPeriod: number;
  perDay: number;
  leadTimeDays: number;
  /** Days until it sells out at the current pace (null = no recent sales). */
  daysLeft: number | null;
  suggested: number;
  reason: ReorderReason;
}

export interface ReorderOptions {
  periodDays: number;
  coverDays: number;
  leadTimeDays: (item: StockItem) => number;
}

export function reorderSuggestions(
  items: StockItem[],
  soldByItem: Map<string, number>,
  options: ReorderOptions,
): ReorderLine[] {
  const period = Math.max(options.periodDays, 1);
  const lines: ReorderLine[] = [];
  for (const item of items) {
    if (item.archived || item.stockIn <= 0) continue;
    const left = Math.max(stockLeft(item), 0);
    const soldInPeriod = Math.max(soldByItem.get(item.id) ?? 0, 0);
    const perDay = soldInPeriod / period;
    const leadTimeDays = Math.max(options.leadTimeDays(item), 0);

    const low = left <= item.lowStockAt;
    const runsOut = perDay > 0 && left < perDay * leadTimeDays;
    if (!low && !runsOut) continue;

    const target = Math.max(
      Math.ceil(perDay * (leadTimeDays + Math.max(options.coverDays, 0))),
      item.lowStockAt + 1,
    );
    lines.push({
      item,
      left,
      soldInPeriod,
      perDay,
      leadTimeDays,
      daysLeft: perDay > 0 ? Math.floor(left / perDay) : null,
      suggested: Math.max(target - left, 1),
      reason: left <= 0 ? "sold_out" : low ? "low" : "runs_out",
    });
  }
  return lines.sort(
    (a, b) =>
      (a.daysLeft ?? Number.MAX_SAFE_INTEGER) - (b.daysLeft ?? Number.MAX_SAFE_INTEGER) ||
      a.left - b.left ||
      a.item.name.localeCompare(b.item.name),
  );
}

/** Message for the supplier, ready to paste into Telegram. */
export function supplierOrderText(
  supplierName: string,
  lines: Array<{ item: StockItem; qty: number }>,
): string {
  const rows = lines
    .filter((line) => line.qty > 0)
    .map(({ item, qty }) => {
      const variant = [
        item.size === "Default" || item.size === "One size" ? "" : item.size,
        item.color,
      ]
        .filter(Boolean)
        .join(" ");
      return `• ${item.name}${variant ? ` (${variant})` : ""} × ${qty}`;
    });
  const total = lines.reduce((sum, line) => sum + Math.max(line.qty, 0), 0);
  return [
    `Hello${supplierName ? ` ${supplierName}` : ""}, this is BillieGrace Closet. We would like to order:`,
    ...rows,
    `Total: ${total} pcs. Please confirm price and delivery date. Thank you!`,
  ].join("\n");
}
