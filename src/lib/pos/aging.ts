/**
 * Slow stock: what is sitting on the shelf and how long since it last sold.
 * Raw numbers come from the stock_aging() database function; the grouping
 * below is pure so the page and the CSV agree.
 */
import { cloud, cloudFail } from "./cloud";
import { localDate, round2, stockLeft, type StockItem } from "./types";

export interface AgingRow {
  stockItemId: string;
  lastSold: string | null;
  lastRestock: string | null;
  sold30: number;
  sold60: number;
  sold90: number;
  soldAll: number;
}

export async function loadStockAging(): Promise<Map<string, AgingRow>> {
  const { data, error } = await cloud().rpc("stock_aging");
  if (error) {
    if (/stock_aging/.test(error.message) || error.code === "PGRST202") {
      throw new Error(
        "Could not load the report: run the Supabase migration 20261201090000_failed_delivery_stock_aging.sql first",
      );
    }
    cloudFail("Could not load the report", error);
  }
  const rows = (data ?? []) as Array<{
    stock_item_id: string;
    last_sold: string | null;
    last_restock: string | null;
    sold_30: number;
    sold_60: number;
    sold_90: number;
    sold_all: number;
  }>;
  return new Map(
    rows.map((row) => [
      row.stock_item_id,
      {
        stockItemId: row.stock_item_id,
        lastSold: row.last_sold,
        lastRestock: row.last_restock,
        sold30: row.sold_30,
        sold60: row.sold_60,
        sold90: row.sold_90,
        soldAll: row.sold_all,
      },
    ]),
  );
}

export type AgeBucket = "90" | "60" | "30" | "moving";

export const BUCKET_LABEL: Record<AgeBucket, string> = {
  "90": "No sale in 90+ days",
  "60": "No sale in 60–89 days",
  "30": "No sale in 30–59 days",
  moving: "Sold in the last 30 days",
};

export interface SlowLine {
  item: StockItem;
  left: number;
  value: number;
  /** Days since the last sale, or since it arrived when it never sold. */
  idleDays: number;
  neverSold: boolean;
  sold90: number;
  /** Share of the stock sold in 90 days: sold ÷ (sold + left). */
  sellThrough: number;
  bucket: AgeBucket;
  lastSold: string | null;
}

function daysBetween(from: string, to: string): number {
  const a = new Date(`${from.slice(0, 10)}T00:00:00`);
  const b = new Date(`${to}T00:00:00`);
  return Math.max(Math.floor((b.getTime() - a.getTime()) / 86_400_000), 0);
}

/** Items with stock left, oldest-idle first. */
export function slowStock(
  items: StockItem[],
  aging: Map<string, AgingRow>,
  today = localDate(),
): SlowLine[] {
  const lines: SlowLine[] = [];
  for (const item of items) {
    if (item.archived) continue;
    const left = stockLeft(item);
    if (left <= 0) continue;
    const row = aging.get(item.id);
    const since = row?.lastSold ?? row?.lastRestock ?? null;
    const idleDays = since ? daysBetween(since, today) : 0;
    const sold90 = row?.sold90 ?? 0;
    const bucket: AgeBucket =
      idleDays >= 90 ? "90" : idleDays >= 60 ? "60" : idleDays >= 30 ? "30" : "moving";
    lines.push({
      item,
      left,
      value: round2(left * item.cost),
      idleDays,
      neverSold: !row?.lastSold,
      sold90,
      sellThrough: sold90 + left > 0 ? sold90 / (sold90 + left) : 0,
      bucket,
      lastSold: row?.lastSold ?? null,
    });
  }
  return lines.sort((a, b) => b.idleDays - a.idleDays || b.value - a.value);
}

export interface SizeSummary {
  size: string;
  left: number;
  sold90: number;
  sellThrough: number;
}

/** Sell-through per size across all products: which sizes to buy less of. */
export function sizeSummary(items: StockItem[], aging: Map<string, AgingRow>): SizeSummary[] {
  const map = new Map<string, { left: number; sold90: number }>();
  for (const item of items) {
    if (item.archived || item.stockIn <= 0) continue;
    const size = item.size || "One size";
    const entry = map.get(size) ?? { left: 0, sold90: 0 };
    entry.left += Math.max(stockLeft(item), 0);
    entry.sold90 += aging.get(item.id)?.sold90 ?? 0;
    map.set(size, entry);
  }
  return [...map.entries()]
    .map(([size, { left, sold90 }]): SizeSummary => ({
      size,
      left,
      sold90,
      sellThrough: sold90 + left > 0 ? sold90 / (sold90 + left) : 0,
    }))
    .sort((a, b) => a.sellThrough - b.sellThrough);
}
