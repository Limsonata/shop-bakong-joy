/** Suppliers: who the shop buys from, plus what was bought from each. */
import { allPages, cloud, cloudFail } from "./cloud";
import { internationalPhone } from "./reminders";
import { round2, type StockItem } from "./types";

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  /** Telegram username (without @) or phone number. */
  telegram: string;
  address: string;
  /** Days from ordering to the goods arriving. */
  leadTimeDays: number;
  note: string;
  archived: boolean;
}

export type SupplierInput = Omit<Supplier, "id" | "archived"> & { archived?: boolean };

interface SupplierRow {
  id: string;
  name: string;
  phone: string;
  telegram: string;
  address: string;
  lead_time_days: number;
  note: string | null;
  archived: boolean;
}

function toSupplier(row: SupplierRow): Supplier {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    telegram: row.telegram,
    address: row.address,
    leadTimeDays: row.lead_time_days,
    note: row.note ?? "",
    archived: row.archived,
  };
}

/** Used when an item has no supplier (or the supplier has no lead time set). */
export const DEFAULT_LEAD_TIME_DAYS = 7;

export async function listSuppliers(includeArchived = false): Promise<Supplier[]> {
  let query = cloud().from("suppliers").select("*").order("name");
  if (!includeArchived) query = query.eq("archived", false);
  const { data, error } = await query;
  if (error) cloudFail("Could not load suppliers", error);
  return (data as SupplierRow[]).map(toSupplier);
}

function toRow(input: Partial<SupplierInput>): Record<string, unknown> {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name !== undefined) row.name = input.name.trim();
  if (input.phone !== undefined) row.phone = input.phone.trim();
  if (input.telegram !== undefined) row.telegram = input.telegram.trim().replace(/^@/, "");
  if (input.address !== undefined) row.address = input.address.trim();
  if (input.leadTimeDays !== undefined) {
    row.lead_time_days = Math.min(Math.max(Math.round(input.leadTimeDays), 0), 365);
  }
  if (input.note !== undefined) row.note = input.note.trim() || null;
  if (input.archived !== undefined) row.archived = input.archived;
  return row;
}

function friendly(context: string, error: { code?: string; message: string }): never {
  if (error.code === "23505")
    throw new Error(`${context}: a supplier with that name already exists`);
  cloudFail(context, error);
}

export async function createSupplier(input: SupplierInput): Promise<Supplier> {
  if (!input.name.trim()) throw new Error("Enter the supplier's name");
  const { data, error } = await cloud().from("suppliers").insert(toRow(input)).select("*").single();
  if (error) friendly("Could not add the supplier", error);
  return toSupplier(data as SupplierRow);
}

export async function updateSupplier(id: string, patch: Partial<SupplierInput>): Promise<Supplier> {
  if (patch.name !== undefined && !patch.name.trim()) throw new Error("Enter the supplier's name");
  const { data, error } = await cloud()
    .from("suppliers")
    .update(toRow(patch))
    .eq("id", id)
    .select("*")
    .single();
  if (error) friendly("Could not save the supplier", error);
  return toSupplier(data as SupplierRow);
}

/** Set the default supplier on several stock rows at once (e.g. every size of a product). */
export async function setItemsSupplier(stockItemIds: string[], supplierId: string | null) {
  if (!stockItemIds.length) return;
  const { error } = await cloud()
    .from("stock_items")
    .update({ supplier_id: supplierId, updated_at: new Date().toISOString() })
    .in("id", stockItemIds);
  if (error) cloudFail("Could not set the supplier", error);
}

export interface SupplierStats {
  restocks: number;
  units: number;
  spent: number;
  lastRestock: string | null;
}

/** Restocks recorded against each supplier (by supplier id). */
export async function supplierStats(): Promise<Map<string, SupplierStats>> {
  const rows = await allPages<{
    supplier_id: string;
    delta: number;
    unit_cost: number | string | null;
    /** Share of a shipment's delivery fee (whole line). Missing before the receipts migration. */
    delivery_share?: number | string | null;
    created_at: string;
  }>("Could not load restocks", (from, to) =>
    cloud()
      .from("stock_movements")
      .select("*")
      .eq("reason", "restock")
      .not("supplier_id", "is", null)
      .order("created_at", { ascending: false })
      .range(from, to),
  );
  const stats = new Map<string, SupplierStats>();
  for (const row of rows) {
    const entry = stats.get(row.supplier_id) ?? {
      restocks: 0,
      units: 0,
      spent: 0,
      lastRestock: null,
    };
    entry.restocks += 1;
    entry.units += row.delta;
    entry.spent = round2(
      entry.spent + row.delta * Number(row.unit_cost ?? 0) + Number(row.delivery_share ?? 0),
    );
    if (!entry.lastRestock || row.created_at > entry.lastRestock)
      entry.lastRestock = row.created_at;
    stats.set(row.supplier_id, entry);
  }
  return stats;
}

/**
 * Units sold per stock item since a date (net of returns: sale_items.qty is
 * what the customer kept). Cancelled sales are left out.
 */
export async function unitsSoldSince(since: string): Promise<Map<string, number>> {
  const rows = await allPages<{ stock_item_id: string | null; qty: number }>(
    "Could not load recent sales",
    (from, to) =>
      cloud()
        .from("sale_items")
        .select("stock_item_id, qty, sales!inner(sold_at, status)")
        .gte("sales.sold_at", since)
        .eq("sales.status", "confirmed")
        .not("stock_item_id", "is", null)
        .order("id")
        .range(from, to),
  );
  const sold = new Map<string, number>();
  for (const row of rows) {
    if (!row.stock_item_id) continue;
    sold.set(row.stock_item_id, (sold.get(row.stock_item_id) ?? 0) + row.qty);
  }
  return sold;
}

/** Link to a Telegram chat: a username, or the phone number when no username is set. */
export function supplierTelegramLink(
  supplier: Pick<Supplier, "telegram" | "phone">,
): string | null {
  const handle = supplier.telegram
    .trim()
    .replace(/^@/, "")
    .replace(/^https?:\/\/t\.me\//, "");
  if (handle && /^[a-zA-Z][\w]{3,}$/.test(handle)) return `https://t.me/${handle}`;
  const phone = internationalPhone(handle || supplier.phone);
  return phone ? `https://t.me/${phone}` : null;
}

/** All size/colour rows of one product, matched the same way as the low-stock list. */
export interface ProductGroup {
  key: string;
  name: string;
  category: string;
  rows: StockItem[];
}

export function groupByProduct(items: StockItem[]): ProductGroup[] {
  const groups = new Map<string, ProductGroup>();
  for (const item of items) {
    if (item.archived) continue;
    const key = item.productId || `${item.name.trim().toLowerCase()}|${item.category}`;
    const group = groups.get(key) ?? { key, name: item.name, category: item.category, rows: [] };
    group.rows.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}
