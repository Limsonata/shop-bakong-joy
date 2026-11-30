/** Stocktakes: count many items, review the differences, then apply them in one go. */
import { cloud, cloudFail } from "./cloud";

export type StocktakeStatus = "draft" | "finalised" | "cancelled";

export interface Stocktake {
  id: string;
  code: string;
  status: StocktakeStatus;
  /** null = the whole shop. */
  category: string | null;
  note: string;
  itemsCounted: number;
  itemsChanged: number;
  unitsDiff: number;
  valueDiff: number;
  createdAt: string;
  finalisedAt: string | null;
}

export interface StocktakeLine {
  stockItemId: string;
  counted: number;
  /** System number when this item was last counted. */
  expected: number;
  countedAt: string;
}

interface StocktakeRow {
  id: string;
  code: string;
  status: StocktakeStatus;
  category: string | null;
  note: string | null;
  items_counted: number;
  items_changed: number;
  units_diff: number;
  value_diff: number | string;
  created_at: string;
  finalised_at: string | null;
}

interface LineRow {
  stock_item_id: string;
  counted: number;
  expected: number;
  counted_at: string;
}

function toStocktake(row: StocktakeRow): Stocktake {
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    category: row.category,
    note: row.note ?? "",
    itemsCounted: row.items_counted,
    itemsChanged: row.items_changed,
    unitsDiff: row.units_diff,
    valueDiff: Number(row.value_diff),
    createdAt: row.created_at,
    finalisedAt: row.finalised_at,
  };
}

function toLine(row: LineRow): StocktakeLine {
  return {
    stockItemId: row.stock_item_id,
    counted: row.counted,
    expected: row.expected,
    countedAt: row.counted_at,
  };
}

export async function listStocktakes(limit = 30): Promise<Stocktake[]> {
  const { data, error } = await cloud()
    .from("stocktakes")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) cloudFail("Could not load stocktakes", error);
  return (data as StocktakeRow[]).map(toStocktake);
}

export async function startStocktake(input: { category: string | null; note?: string }) {
  const { data, error } = await cloud()
    .from("stocktakes")
    .insert({ category: input.category, note: input.note?.trim() || null })
    .select("*")
    .single();
  if (error) cloudFail("Could not start the stocktake", error);
  return toStocktake(data as StocktakeRow);
}

export async function listStocktakeLines(stocktakeId: string): Promise<StocktakeLine[]> {
  const { data, error } = await cloud()
    .from("stocktake_lines")
    .select("stock_item_id, counted, expected, counted_at")
    .eq("stocktake_id", stocktakeId)
    .limit(5000);
  if (error) cloudFail("Could not load the count", error);
  return (data as LineRow[]).map(toLine);
}

/**
 * Save a count. `add` adds to what was already counted (one scan = +1);
 * otherwise the number replaces it. `counted: null` removes the line.
 * Returns null when the line was removed.
 */
export async function saveCount(
  stocktakeId: string,
  stockItemId: string,
  counted: number | null,
  add = false,
): Promise<StocktakeLine | null> {
  if (counted !== null && (!Number.isInteger(counted) || (!add && counted < 0))) {
    throw new Error("Enter a whole number, 0 or more");
  }
  const { data, error } = await cloud().rpc("set_stocktake_count", {
    p_stocktake: stocktakeId,
    p_item: stockItemId,
    p_counted: counted,
    p_add: add,
  });
  if (error) cloudFail("Could not save the count", error);
  const row = data as LineRow | null;
  return row?.stock_item_id ? toLine(row) : null;
}

export async function finaliseStocktake(stocktakeId: string): Promise<Stocktake> {
  const { data, error } = await cloud().rpc("finalise_stocktake", { p_stocktake: stocktakeId });
  if (error) cloudFail("Could not finish the stocktake", error);
  return toStocktake(data as StocktakeRow);
}

export async function cancelStocktake(stocktakeId: string): Promise<void> {
  const { error } = await cloud()
    .from("stocktakes")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", stocktakeId)
    .eq("status", "draft");
  if (error) cloudFail("Could not cancel the stocktake", error);
}
