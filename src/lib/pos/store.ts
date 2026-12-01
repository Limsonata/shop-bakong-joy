/**
 * POS data layer: inventory, sales and the cash book.
 *
 * Backend selection matches the rest of the app — Supabase when configured
 * (`VITE_SUPABASE_URL` + key), otherwise the seeded localStorage backend so the
 * shop can work offline. Both paths expose exactly the same functions, so the
 * UI never needs to know which one is live.
 */
import { isSupabaseConfigured, supabase } from "../supabase";
import {
  mutate,
  newId,
  nextSaleCode,
  nextSku,
  readSnapshot,
  recalcSaleTotals,
  replaceSnapshot,
  resetToSeed,
  type PosSnapshot,
} from "./localBackend";
import { allocateDelivery, type StockReceiptInput, type StockReceiptResult } from "./stockReceipt";
import {
  DEFAULT_LOW_STOCK_AT,
  balanceOwed,
  courierDue,
  isRunningCost,
  localDate,
  lowStockProducts,
  round2,
  stockLeft,
  type FinanceEntry,
  type FinanceEntryInput,
  type Sale,
  type SaleInput,
  type SaleItem,
  type ShopSummary,
  type StockItem,
  type StockItemInput,
  type StockMovement,
} from "./types";

export const usingCloud = isSupabaseConfigured;

/** True when data lives only in this browser — the UI warns about backups. */
export const usingLocalOnly = !isSupabaseConfigured;

// ─────────────────────────────── row mappers ───────────────────────────────

interface StockRow {
  id: string;
  sku: string;
  name: string;
  category: string;
  size: string;
  color: string;
  cost: number | string;
  price: number | string;
  stock_in: number;
  sold: number;
  low_stock_at: number;
  archived: boolean;
  note: string | null;
  updated_at: string;
  product_id: string | null;
  supplier_id?: string | null;
}

function toStockItem(row: StockRow): StockItem {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    category: row.category,
    size: row.size,
    color: row.color,
    cost: Number(row.cost),
    price: Number(row.price),
    stockIn: row.stock_in,
    sold: row.sold,
    lowStockAt: row.low_stock_at,
    archived: row.archived,
    note: row.note ?? "",
    updatedAt: row.updated_at,
    productId: row.product_id ?? null,
    supplierId: row.supplier_id ?? null,
  };
}

interface SaleItemRow {
  id: string;
  stock_item_id: string | null;
  name: string;
  size: string;
  color: string;
  qty: number;
  unit_price: number | string;
  unit_cost: number | string;
  returned_qty?: number | null;
}

interface SaleRow {
  id: string;
  code: string;
  sold_at: string;
  customer_name: string;
  phone: string;
  address: string;
  city: string;
  channel: Sale["channel"];
  delivery_method: string;
  delivery_fee: number | string;
  delivery_status: Sale["deliveryStatus"];
  status: Sale["status"];
  subtotal: number | string;
  discount: number | string;
  total: number | string;
  paid: number | string;
  payment_method: string;
  note: string | null;
  created_at: string;
  order_id?: string | null;
  courier_id?: string | null;
  cod_status?: Sale["codStatus"];
  cod_remittance_id?: string | null;
  sale_items?: SaleItemRow[] | null;
}

function toSale(row: SaleRow): Sale {
  return {
    id: row.id,
    code: row.code,
    soldAt: row.sold_at,
    customerName: row.customer_name,
    phone: row.phone,
    address: row.address,
    city: row.city,
    channel: row.channel,
    deliveryMethod: row.delivery_method,
    deliveryFee: Number(row.delivery_fee),
    deliveryStatus: row.delivery_status,
    status: row.status,
    subtotal: Number(row.subtotal),
    discount: Number(row.discount),
    total: Number(row.total),
    paid: Number(row.paid),
    paymentMethod: row.payment_method,
    note: row.note ?? "",
    createdAt: row.created_at,
    orderId: row.order_id ?? null,
    courierId: row.courier_id ?? null,
    codStatus: row.cod_status ?? null,
    codRemittanceId: row.cod_remittance_id ?? null,
    items: (row.sale_items ?? []).map(
      (item): SaleItem => ({
        id: item.id,
        stockItemId: item.stock_item_id,
        name: item.name,
        size: item.size,
        color: item.color,
        qty: item.qty,
        unitPrice: Number(item.unit_price),
        unitCost: Number(item.unit_cost),
        returnedQty: Number(item.returned_qty ?? 0),
      }),
    ),
  };
}

interface FinanceRow {
  id: string;
  entry_date: string;
  kind: FinanceEntry["kind"];
  description: string;
  category: string;
  amount: number | string;
  method: string;
  source: FinanceEntry["source"];
  sale_id: string | null;
  created_at: string;
}

function toFinanceEntry(row: FinanceRow): FinanceEntry {
  return {
    id: row.id,
    entryDate: row.entry_date,
    kind: row.kind,
    description: row.description,
    category: row.category,
    amount: Number(row.amount),
    method: row.method,
    source: row.source,
    saleId: row.sale_id,
    createdAt: row.created_at,
  };
}

function fail(context: string, error: { message: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

/** PostgREST error for an RPC that does not exist yet (migration not run). */
function isMissingFunction(error: { code?: string; message: string }): boolean {
  return error.code === "PGRST202" || /could not find the function/i.test(error.message);
}

const SALE_SELECT = "*, sale_items(*)";

// ───────────────────────────────── stock ──────────────────────────────────

export async function listStockItems(includeArchived = false): Promise<StockItem[]> {
  if (usingCloud && supabase) {
    let query = supabase.from("stock_items").select("*").order("sku");
    if (!includeArchived) query = query.eq("archived", false);
    const { data, error } = await query;
    if (error) fail("Could not load stock", error);
    return (data as StockRow[]).map(toStockItem);
  }

  const items = readSnapshot().stockItems;
  return [...(includeArchived ? items : items.filter((item) => !item.archived))].sort((a, b) =>
    a.sku.localeCompare(b.sku, undefined, { numeric: true }),
  );
}

export async function createStockItem(input: StockItemInput): Promise<StockItem> {
  if (usingCloud && supabase) {
    const sku = input.sku?.trim() || nextSku(await listStockItems(true));
    const { data, error } = await supabase
      .from("stock_items")
      .insert({
        sku,
        name: input.name.trim(),
        category: input.category,
        size: input.size,
        color: input.color,
        cost: input.cost,
        price: input.price,
        stock_in: input.stockIn,
        low_stock_at: input.lowStockAt ?? DEFAULT_LOW_STOCK_AT,
        note: input.note ?? null,
      })
      .select("*")
      .single();
    if (error) fail("Could not add stock item", error);
    if (input.stockIn > 0) {
      await supabase.from("stock_movements").insert({
        stock_item_id: (data as StockRow).id,
        delta: input.stockIn,
        reason: "restock",
        unit_cost: input.cost,
        reference: "initial stock",
      });
    }
    return toStockItem(data as StockRow);
  }

  return mutate((snapshot) => {
    const sku = input.sku?.trim() || nextSku(snapshot.stockItems);
    if (snapshot.stockItems.some((item) => item.sku.toLowerCase() === sku.toLowerCase())) {
      throw new Error(`SKU ${sku} already exists`);
    }
    const item: StockItem = {
      id: newId("st"),
      sku,
      name: input.name.trim(),
      category: input.category,
      size: input.size,
      color: input.color,
      cost: input.cost,
      price: input.price,
      stockIn: input.stockIn,
      sold: 0,
      lowStockAt: input.lowStockAt ?? DEFAULT_LOW_STOCK_AT,
      archived: false,
      note: input.note ?? "",
      updatedAt: new Date().toISOString(),
    };
    snapshot.stockItems.push(item);
    if (input.stockIn > 0) {
      snapshot.movements.unshift({
        id: newId("mv"),
        stockItemId: item.id,
        delta: input.stockIn,
        reason: "restock",
        unitCost: input.cost,
        reference: "initial stock",
        createdAt: new Date().toISOString(),
      });
    }
    return item;
  });
}

export async function updateStockItem(
  id: string,
  patch: Partial<StockItemInput> & { archived?: boolean; sold?: number },
): Promise<StockItem> {
  if (usingCloud && supabase) {
    const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) payload.name = patch.name.trim();
    if (patch.category !== undefined) payload.category = patch.category;
    if (patch.size !== undefined) payload.size = patch.size;
    if (patch.color !== undefined) payload.color = patch.color;
    if (patch.cost !== undefined) payload.cost = patch.cost;
    if (patch.price !== undefined) payload.price = patch.price;
    if (patch.stockIn !== undefined) payload.stock_in = patch.stockIn;
    if (patch.sold !== undefined) payload.sold = patch.sold;
    if (patch.lowStockAt !== undefined) payload.low_stock_at = patch.lowStockAt;
    if (patch.note !== undefined) payload.note = patch.note;
    if (patch.archived !== undefined) payload.archived = patch.archived;

    const { data, error } = await supabase
      .from("stock_items")
      .update(payload)
      .eq("id", id)
      .select("*")
      .single();
    if (error) fail("Could not update stock item", error);
    return toStockItem(data as StockRow);
  }

  return mutate((snapshot) => {
    const item = snapshot.stockItems.find((candidate) => candidate.id === id);
    if (!item) throw new Error("Stock item not found");
    Object.assign(item, {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.size !== undefined ? { size: patch.size } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.cost !== undefined ? { cost: patch.cost } : {}),
      ...(patch.price !== undefined ? { price: patch.price } : {}),
      ...(patch.stockIn !== undefined ? { stockIn: patch.stockIn } : {}),
      ...(patch.sold !== undefined ? { sold: patch.sold } : {}),
      ...(patch.lowStockAt !== undefined ? { lowStockAt: patch.lowStockAt } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      updatedAt: new Date().toISOString(),
    });
    return item;
  });
}

export interface RestockInput {
  stockItemId: string;
  quantity: number;
  unitCost?: number;
  supplier?: string;
  /** Supplier from the Suppliers list (cloud only). Becomes the item's default. */
  supplierId?: string | null;
  /** Post the purchase to the cash book as an Inventory expense. */
  postExpense: boolean;
}

export async function restockItem(input: RestockInput): Promise<StockItem> {
  if (input.quantity <= 0) throw new Error("Restock quantity must be greater than zero");

  if (usingCloud && supabase) {
    const { data, error } = await supabase.rpc("record_restock", {
      target_item: input.stockItemId,
      quantity: input.quantity,
      new_unit_cost: input.unitCost ?? null,
      supplier: input.supplier ?? null,
      post_expense: input.postExpense,
      // Only sent when set, so restocks keep working before the migration runs.
      ...(input.supplierId ? { p_supplier_id: input.supplierId } : {}),
    });
    if (error) fail("Could not record restock", error);
    return toStockItem(data as StockRow);
  }

  return mutate((snapshot) => {
    const item = snapshot.stockItems.find((candidate) => candidate.id === input.stockItemId);
    if (!item) throw new Error("Stock item not found");
    // Actual price paid for this batch (defaults to the current average).
    const purchaseCost = input.unitCost ?? item.cost;
    // Weighted average cost: blend units on hand with the new batch,
    // matching the record_restock RPC.
    const unitsLeft = Math.max(item.stockIn - item.sold, 0);
    const avgCost = round2(
      (unitsLeft * item.cost + input.quantity * purchaseCost) / (unitsLeft + input.quantity),
    );
    item.stockIn += input.quantity;
    item.cost = avgCost;
    item.updatedAt = new Date().toISOString();

    snapshot.movements.unshift({
      id: newId("mv"),
      stockItemId: item.id,
      delta: input.quantity,
      reason: "restock",
      unitCost: purchaseCost,
      reference: input.supplier ?? null,
      createdAt: new Date().toISOString(),
    });

    if (input.postExpense && purchaseCost > 0) {
      const today = localDate();
      snapshot.financeEntries.unshift({
        id: newId("fe"),
        entryDate: today,
        kind: "expense",
        description: `Restock ${input.quantity} x ${item.name}${input.supplier ? ` (${input.supplier})` : ""}`,
        category: "Inventory",
        amount: round2(purchaseCost * input.quantity),
        method: "cash",
        source: "manual",
        saleId: null,
        createdAt: new Date().toISOString(),
      });
    }
    return item;
  });
}

interface StockReceiptRow {
  code: string;
  items_count: number;
  units_count: number;
  goods_total: number | string;
  delivery_fee: number | string;
  expense_posted: boolean;
}

/**
 * Receive one supplier shipment holding many items, with ONE delivery fee that is
 * shared across the items and added to their cost. All lines are validated first and
 * saved together, so a bad line never leaves a half-saved shipment.
 */
export async function recordStockReceipt(input: StockReceiptInput): Promise<StockReceiptResult> {
  const deliveryFee = input.deliveryFee || 0;
  if (input.lines.length === 0) throw new Error("Add at least one item to the shipment");
  if (!Number.isFinite(deliveryFee) || deliveryFee < 0) {
    throw new Error("Delivery fee cannot be negative");
  }
  input.lines.forEach((line, index) => {
    const label = `Item ${index + 1}`;
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error(`${label}: quantity must be a whole number above zero`);
    }
    if (!Number.isFinite(line.unitCost) || line.unitCost < 0) {
      throw new Error(`${label}: enter the cost per unit (0 or more)`);
    }
    if (line.stockItemId === null && !line.name?.trim()) {
      throw new Error(`${label}: enter a name for the new item`);
    }
  });

  if (usingCloud && supabase) {
    const { data, error } = await supabase.rpc("record_stock_receipt", {
      p_lines: input.lines.map((line) => ({
        stock_item_id: line.stockItemId,
        quantity: line.quantity,
        unit_cost: line.unitCost,
        name: line.name ?? null,
        category: line.category ?? null,
        size: line.size ?? null,
        color: line.color ?? null,
        price: line.price ?? 0,
      })),
      p_delivery_fee: deliveryFee,
      p_allocation: input.allocation,
      p_supplier_id: input.supplierId ?? null,
      p_supplier: input.supplier ?? null,
      p_post_expense: input.postExpense,
    });
    if (error) fail("Could not record the shipment", error);
    const row = data as StockReceiptRow;
    return {
      code: row.code,
      itemsCount: row.items_count,
      unitsCount: row.units_count,
      goodsTotal: Number(row.goods_total),
      deliveryFee: Number(row.delivery_fee),
      expensePosted: row.expense_posted,
    };
  }

  return mutate((snapshot) => {
    const { shares } = allocateDelivery(input.lines, deliveryFee, input.allocation);
    const code = `R-${localDate().replaceAll("-", "").slice(2)}-${newId("r").slice(-3)}`;
    const now = new Date().toISOString();
    const supplier = input.supplier?.trim() || null;
    const reference = supplier ? `${code} · ${supplier}` : code;
    let goods = 0;
    let units = 0;

    // Resolve every existing item up front so nothing is half-applied.
    const existing = input.lines.map((line) => {
      if (line.stockItemId === null) return null;
      const item = snapshot.stockItems.find((candidate) => candidate.id === line.stockItemId);
      if (!item) throw new Error("Stock item not found");
      return item;
    });

    input.lines.forEach((line, index) => {
      const lineLanded = line.quantity * line.unitCost + shares[index].share;
      let item = existing[index];
      if (item) {
        const unitsLeft = Math.max(item.stockIn - item.sold, 0);
        item.cost = round2((unitsLeft * item.cost + lineLanded) / (unitsLeft + line.quantity));
        item.stockIn += line.quantity;
        item.updatedAt = now;
      } else {
        item = {
          id: newId("st"),
          sku: nextSku(snapshot.stockItems),
          name: (line.name ?? "").trim(),
          category: line.category?.trim() || "Other",
          size: line.size?.trim() ?? "",
          color: line.color?.trim() ?? "",
          cost: round2(lineLanded / line.quantity),
          price: Math.max(line.price ?? 0, 0),
          stockIn: line.quantity,
          sold: 0,
          lowStockAt: DEFAULT_LOW_STOCK_AT,
          archived: false,
          note: "",
          updatedAt: now,
        };
        snapshot.stockItems.push(item);
      }
      snapshot.movements.unshift({
        id: newId("mv"),
        stockItemId: item.id,
        delta: line.quantity,
        reason: "restock",
        unitCost: line.unitCost,
        reference,
        createdAt: now,
      });
      goods += line.quantity * line.unitCost;
      units += line.quantity;
    });

    const expensePosted = input.postExpense && goods + deliveryFee > 0;
    if (expensePosted) {
      snapshot.financeEntries.unshift({
        id: newId("fe"),
        entryDate: localDate(),
        kind: "expense",
        description: `Stock shipment ${code}${supplier ? ` (${supplier})` : ""}: goods ${round2(goods).toFixed(2)} + delivery ${round2(deliveryFee).toFixed(2)}`,
        category: "Inventory",
        amount: round2(goods + deliveryFee),
        method: "cash",
        source: "manual",
        saleId: null,
        createdAt: now,
      });
    }

    return {
      code,
      itemsCount: input.lines.length,
      unitsCount: units,
      goodsTotal: round2(goods),
      deliveryFee: round2(deliveryFee),
      expensePosted,
    };
  });
}

export interface StockAdjustmentInput {
  stockItemId: string;
  delta: number;
  reason: Extract<StockMovement["reason"], "adjustment" | "loss" | "return">;
  note?: string;
}

export async function adjustStock(input: StockAdjustmentInput): Promise<StockItem> {
  if (input.delta === 0) throw new Error("Adjustment cannot be zero");

  if (usingCloud && supabase) {
    // One transaction (stock + movement) when the migration has run.
    const { data: rpcData, error: rpcError } = await supabase.rpc("adjust_stock", {
      target_item: input.stockItemId,
      p_delta: input.delta,
      p_reason: input.reason,
      p_note: input.note ?? null,
    });
    if (!rpcError) return toStockItem(rpcData as StockRow);
    if (!isMissingFunction(rpcError)) fail("Could not adjust stock", rpcError);

    const { data: current, error: readError } = await supabase
      .from("stock_items")
      .select("*")
      .eq("id", input.stockItemId)
      .single();
    if (readError) fail("Could not load stock item", readError);
    const item = toStockItem(current as StockRow);

    const { data, error } = await supabase
      .from("stock_items")
      .update({ stock_in: item.stockIn + input.delta, updated_at: new Date().toISOString() })
      .eq("id", input.stockItemId)
      .select("*")
      .single();
    if (error) fail("Could not adjust stock", error);

    await supabase.from("stock_movements").insert({
      stock_item_id: input.stockItemId,
      delta: input.delta,
      reason: input.reason,
      reference: input.note ?? null,
    });
    return toStockItem(data as StockRow);
  }

  return mutate((snapshot) => {
    const item = snapshot.stockItems.find((candidate) => candidate.id === input.stockItemId);
    if (!item) throw new Error("Stock item not found");
    item.stockIn += input.delta;
    item.updatedAt = new Date().toISOString();
    snapshot.movements.unshift({
      id: newId("mv"),
      stockItemId: item.id,
      delta: input.delta,
      reason: input.reason,
      unitCost: null,
      reference: input.note ?? null,
      createdAt: new Date().toISOString(),
    });
    return item;
  });
}

export async function listStockMovements(limit = 60): Promise<StockMovement[]> {
  if (usingCloud && supabase) {
    const { data, error } = await supabase
      .from("stock_movements")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) fail("Could not load stock movements", error);
    return (
      data as Array<{
        id: string;
        stock_item_id: string;
        delta: number;
        reason: StockMovement["reason"];
        unit_cost: number | string | null;
        reference: string | null;
        created_at: string;
      }>
    ).map((row) => ({
      id: row.id,
      stockItemId: row.stock_item_id,
      delta: row.delta,
      reason: row.reason,
      unitCost: row.unit_cost === null ? null : Number(row.unit_cost),
      reference: row.reference,
      createdAt: row.created_at,
    }));
  }
  return readSnapshot().movements.slice(0, limit);
}

// ───────────────────────────────── sales ──────────────────────────────────

/** Delivered cash-on-delivery sales whose cash is still with a courier (online database only). */
export async function listCodSales(): Promise<Sale[]> {
  if (!usingCloud || !supabase) return [];
  const { data, error } = await supabase
    .from("sales")
    .select(SALE_SELECT)
    .eq("status", "confirmed")
    .eq("cod_status", "with_courier")
    .order("sold_at", { ascending: true })
    .limit(1000);
  if (error) {
    if (isMissingFunction(error) || /cod_status/.test(error.message)) {
      throw new Error("Could not load COD deliveries: run the Supabase migration first");
    }
    fail("Could not load COD deliveries", error);
  }
  return (data as SaleRow[]).map(toSale);
}

export async function listSales(limit = 300): Promise<Sale[]> {
  if (usingCloud && supabase) {
    const { data, error } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .order("sold_at", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) fail("Could not load sales", error);
    return (data as SaleRow[]).map(toSale);
  }

  return [...readSnapshot().sales]
    .sort((a, b) =>
      a.soldAt === b.soldAt ? b.code.localeCompare(a.code) : b.soldAt.localeCompare(a.soldAt),
    )
    .slice(0, limit);
}

/** A sale by its code, or null. Cloud mode looks it up in Supabase. */
export async function findSaleByCode(code: string): Promise<Sale | null> {
  if (usingCloud && supabase) {
    const { data, error } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .eq("code", code)
      .maybeSingle();
    if (error) fail("Could not look up the sale", error);
    return data ? toSale(data as SaleRow) : null;
  }
  return readSnapshot().sales.find((sale) => sale.code === code) ?? null;
}

/**
 * Record a sale: writes the sale + lines, decrements stock and posts the cash
 * received to the ledger. On Supabase this is one atomic `record_sale` call.
 */
export async function recordSale(input: SaleInput): Promise<Sale> {
  if (input.items.length === 0) throw new Error("Add at least one item to the sale");

  if (usingCloud && supabase) {
    const { data, error } = await supabase.rpc("record_sale", {
      payload: {
        code: input.code,
        soldAt: input.soldAt,
        customerName: input.customerName,
        phone: input.phone,
        address: input.address,
        city: input.city,
        channel: input.channel,
        deliveryMethod: input.deliveryMethod,
        deliveryFee: input.deliveryFee,
        deliveryStatus: input.deliveryStatus,
        discount: input.discount,
        paid: input.paid,
        paymentMethod: input.paymentMethod,
        note: input.note,
        items: input.items,
      },
    });
    if (error) fail("Could not save the sale", error);
    const created = data as SaleRow;
    const { data: full } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .eq("id", created.id)
      .single();
    return toSale((full ?? created) as SaleRow);
  }

  return mutate((snapshot) => {
    // Validate stock before touching anything.
    for (const line of input.items) {
      if (!line.stockItemId) continue;
      const item = snapshot.stockItems.find((candidate) => candidate.id === line.stockItemId);
      if (!item) throw new Error(`${line.name} is no longer in the stock list`);
      if (stockLeft(item) < line.qty) {
        throw new Error(`Not enough stock for ${item.name} (${stockLeft(item)} left)`);
      }
    }

    const now = new Date().toISOString();
    const code = nextSaleCode(snapshot.sales);
    const sale: Sale = recalcSaleTotals({
      id: newId("sl"),
      code,
      soldAt: input.soldAt,
      customerName: input.customerName.trim() || "Walk-in customer",
      phone: input.phone.trim(),
      address: input.address.trim(),
      city: input.city.trim(),
      channel: input.channel,
      deliveryMethod: input.deliveryMethod,
      deliveryFee: input.deliveryFee,
      deliveryStatus: input.deliveryStatus,
      status: "confirmed",
      subtotal: 0,
      discount: input.discount,
      total: 0,
      paid: round2(input.paid),
      paymentMethod: input.paymentMethod,
      note: input.note.trim(),
      createdAt: now,
      items: input.items.map((line, index) => {
        const item = line.stockItemId
          ? snapshot.stockItems.find((candidate) => candidate.id === line.stockItemId)
          : undefined;
        return {
          id: `${code}_${index}`,
          stockItemId: line.stockItemId,
          name: line.name,
          size: line.size,
          color: line.color,
          qty: line.qty,
          unitPrice: line.unitPrice,
          unitCost: line.unitCost || item?.cost || 0,
        };
      }),
    });

    for (const line of sale.items) {
      if (!line.stockItemId) continue;
      const item = snapshot.stockItems.find((candidate) => candidate.id === line.stockItemId);
      if (!item) continue;
      item.sold += line.qty;
      item.updatedAt = now;
      snapshot.movements.unshift({
        id: newId("mv"),
        stockItemId: item.id,
        delta: -line.qty,
        reason: "sale",
        unitCost: line.unitCost,
        reference: sale.code,
        createdAt: now,
      });
    }

    snapshot.sales.unshift(sale);

    if (sale.paid > 0) {
      snapshot.financeEntries.unshift({
        id: newId("fe"),
        entryDate: sale.soldAt,
        kind: "income",
        description: `Sale ${sale.code} — ${sale.customerName}`,
        category: "Sales",
        amount: sale.paid,
        method: sale.paymentMethod,
        source: "sale",
        saleId: sale.id,
        createdAt: now,
      });
    }

    return sale;
  });
}

/** Collect the remaining balance (or part of it) on a booking. */
export async function addSalePayment(
  saleId: string,
  amount: number,
  method = "cash",
): Promise<Sale> {
  if (amount <= 0) throw new Error("Payment must be greater than zero");

  if (usingCloud && supabase) {
    const { error } = await supabase.rpc("record_sale_payment", {
      target_sale: saleId,
      payment_amount: amount,
      payment_method: method,
    });
    if (error) fail("Could not record the payment", error);
    const { data, error: readError } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .eq("id", saleId)
      .single();
    if (readError) fail("Could not reload the sale", readError);
    return toSale(data as SaleRow);
  }

  return mutate((snapshot) => {
    const sale = snapshot.sales.find((candidate) => candidate.id === saleId);
    if (!sale) throw new Error("Sale not found");
    sale.paid = round2(sale.paid + amount);
    const now = new Date().toISOString();
    snapshot.financeEntries.unshift({
      id: newId("fe"),
      entryDate: localDate(),
      kind: "income",
      description: `Balance payment ${sale.code} — ${sale.customerName}`,
      category: "Sales",
      amount: round2(amount),
      method,
      source: "sale",
      saleId: sale.id,
      createdAt: now,
    });
    return sale;
  });
}

export async function updateSale(
  saleId: string,
  patch: Partial<
    Pick<Sale, "deliveryStatus" | "status" | "note" | "deliveryMethod" | "courierId" | "codStatus">
  >,
): Promise<Sale> {
  if (usingCloud && supabase) {
    const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.courierId !== undefined) payload.courier_id = patch.courierId;
    if (patch.codStatus !== undefined) payload.cod_status = patch.codStatus;
    if (patch.deliveryStatus) payload.delivery_status = patch.deliveryStatus;
    if (patch.status) payload.status = patch.status;
    if (patch.deliveryMethod) payload.delivery_method = patch.deliveryMethod;
    if (patch.note !== undefined) payload.note = patch.note;

    const { error } = await supabase.from("sales").update(payload).eq("id", saleId);
    if (error) fail("Could not update the sale", error);
    const { data, error: readError } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .eq("id", saleId)
      .single();
    if (readError) fail("Could not reload the sale", readError);
    return toSale(data as SaleRow);
  }

  return mutate((snapshot) => {
    const sale = snapshot.sales.find((candidate) => candidate.id === saleId);
    if (!sale) throw new Error("Sale not found");
    Object.assign(sale, patch);
    return sale;
  });
}

/** Cancel a sale and put the goods back on the shelf. */
export async function cancelSale(saleId: string): Promise<Sale> {
  if (usingCloud && supabase) {
    const { error } = await supabase.rpc("cancel_sale", { target_sale: saleId });
    if (error) fail("Could not cancel the sale", error);
    const { data, error: readError } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .eq("id", saleId)
      .single();
    if (readError) fail("Could not reload the sale", readError);
    return toSale(data as SaleRow);
  }

  return mutate((snapshot) => {
    const sale = snapshot.sales.find((candidate) => candidate.id === saleId);
    if (!sale) throw new Error("Sale not found");
    if (sale.status === "cancelled") return sale;

    const now = new Date().toISOString();
    for (const line of sale.items) {
      if (!line.stockItemId) continue;
      const item = snapshot.stockItems.find((candidate) => candidate.id === line.stockItemId);
      if (!item) continue;
      item.sold = Math.max(item.sold - line.qty, 0);
      item.updatedAt = now;
      snapshot.movements.unshift({
        id: newId("mv"),
        stockItemId: item.id,
        delta: line.qty,
        reason: "return",
        unitCost: line.unitCost,
        reference: `cancel ${sale.code}`,
        createdAt: now,
      });
    }

    if (sale.paid > 0) {
      snapshot.financeEntries.unshift({
        id: newId("fe"),
        entryDate: localDate(),
        kind: "expense",
        description: `Refund ${sale.code} — ${sale.customerName}`,
        category: "Refund",
        amount: sale.paid,
        method: sale.paymentMethod,
        source: "sale",
        saleId: sale.id,
        createdAt: now,
      });
    }

    sale.status = "cancelled";
    return sale;
  });
}

export interface ReturnLine {
  saleItemId: string;
  qty: number;
}

/**
 * What a return does to the money: returned value comes off the sale, and only
 * what the customer paid above the new total is handed back.
 */
export function previewReturn(sale: Sale, lines: ReturnLine[]) {
  const returned = round2(
    lines.reduce((sum, line) => {
      const item = sale.items.find((candidate) => candidate.id === line.saleItemId);
      return sum + (item ? Math.min(Math.max(line.qty, 0), item.qty) * item.unitPrice : 0);
    }, 0),
  );
  const subtotal = round2(Math.max(sale.subtotal - returned, 0));
  const discount = round2(Math.min(sale.discount, subtotal));
  const total = round2(Math.max(subtotal - discount + sale.deliveryFee, 0));
  const refund = round2(Math.max(sale.paid - total, 0));
  return {
    returned,
    subtotal,
    discount,
    total,
    refund,
    stillOwed: round2(Math.max(total - (sale.paid - refund), 0)),
  };
}

/** Take back some items from a sale: restocks them, lowers the sale and refunds any overpayment. */
export async function returnSaleItems(
  saleId: string,
  lines: ReturnLine[],
  refundMethod?: string,
  note?: string,
): Promise<Sale> {
  const wanted = lines.filter((line) => line.qty > 0);
  if (wanted.length === 0) throw new Error("Choose at least one item to return");

  if (usingCloud && supabase) {
    const { error } = await supabase.rpc("return_sale_items", {
      target_sale: saleId,
      lines: wanted,
      p_refund_method: refundMethod ?? null,
      p_note: note?.trim() || null,
    });
    if (error) {
      if (isMissingFunction(error)) {
        throw new Error("Returns need the latest database migration (supabase db push).");
      }
      fail("Could not record the return", error);
    }
    const { data, error: readError } = await supabase
      .from("sales")
      .select(SALE_SELECT)
      .eq("id", saleId)
      .single();
    if (readError) fail("Could not reload the sale", readError);
    return toSale(data as SaleRow);
  }

  return mutate((snapshot) => {
    const sale = snapshot.sales.find((candidate) => candidate.id === saleId);
    if (!sale) throw new Error("Sale not found");
    if (sale.status === "cancelled") throw new Error(`Sale ${sale.code} is cancelled`);
    const preview = previewReturn(sale, wanted);
    if (preview.returned <= 0) throw new Error("Choose at least one item to return");

    const now = new Date().toISOString();
    for (const line of wanted) {
      const item = sale.items.find((candidate) => candidate.id === line.saleItemId);
      if (!item) continue;
      const qty = Math.min(line.qty, item.qty);
      item.qty -= qty;
      item.returnedQty = (item.returnedQty ?? 0) + qty;
      const stock = item.stockItemId
        ? snapshot.stockItems.find((candidate) => candidate.id === item.stockItemId)
        : undefined;
      if (stock) {
        stock.sold = Math.max(stock.sold - qty, 0);
        stock.updatedAt = now;
        snapshot.movements.unshift({
          id: newId("mv"),
          stockItemId: stock.id,
          delta: qty,
          reason: "return",
          unitCost: item.unitCost,
          reference: `return ${sale.code}`,
          createdAt: now,
        });
      }
    }
    sale.subtotal = preview.subtotal;
    sale.discount = preview.discount;
    sale.total = preview.total;
    sale.paid = round2(sale.paid - preview.refund);
    sale.note = [
      sale.note,
      `Returned ${localDate()}: $${preview.returned}${note ? ` — ${note}` : ""}`,
    ]
      .filter(Boolean)
      .join("\n");
    if (preview.refund > 0) {
      snapshot.financeEntries.unshift({
        id: newId("fe"),
        entryDate: localDate(),
        kind: "expense",
        description: `Return ${sale.code} — ${sale.customerName}`,
        category: "Refund",
        amount: preview.refund,
        method: refundMethod || sale.paymentMethod,
        source: "sale",
        saleId: sale.id,
        createdAt: now,
      });
    }
    return sale;
  });
}

// ───────────────────────────── change history ─────────────────────────────

export interface AuditEntry {
  id: string;
  actor: string;
  action: "insert" | "update" | "delete";
  table: string;
  label: string;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  createdAt: string;
}

/** Who changed prices, stock, order and sale status (newest first). Cloud only. */
export async function listAuditLog(limit = 100): Promise<AuditEntry[]> {
  if (!usingCloud || !supabase) return [];
  const { data, error } = await supabase
    .from("audit_log")
    .select("id, actor, action, table_name, label, old_data, new_data, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) fail("Could not load the change history", error);
  return (
    data as Array<{
      id: string;
      actor: string | null;
      action: string;
      table_name: string;
      label: string | null;
      old_data: Record<string, unknown> | null;
      new_data: Record<string, unknown> | null;
      created_at: string;
    }>
  ).map((row) => ({
    id: row.id,
    actor: row.actor ?? "unknown",
    action: row.action as AuditEntry["action"],
    table: row.table_name,
    label: row.label ?? "",
    oldData: row.old_data,
    newData: row.new_data,
    createdAt: row.created_at,
  }));
}

// ──────────────────────────────── cash book ───────────────────────────────

export async function listFinanceEntries(limit = 500): Promise<FinanceEntry[]> {
  if (usingCloud && supabase) {
    const { data, error } = await supabase
      .from("finance_entries")
      .select("*")
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) fail("Could not load the cash book", error);
    return (data as FinanceRow[]).map(toFinanceEntry);
  }

  return [...readSnapshot().financeEntries]
    .sort((a, b) =>
      a.entryDate === b.entryDate
        ? b.createdAt.localeCompare(a.createdAt)
        : b.entryDate.localeCompare(a.entryDate),
    )
    .slice(0, limit);
}

/** Every sale and cash book entry on one shop day (for the cash up; no row limit). */
export async function loadDay(date: string): Promise<{ sales: Sale[]; entries: FinanceEntry[] }> {
  if (usingCloud && supabase) {
    const client = supabase;
    const page = async <T>(
      label: string,
      query: (
        from: number,
        to: number,
      ) => PromiseLike<{
        data: unknown[] | null;
        error: { message: string } | null;
      }>,
    ): Promise<T[]> => {
      const out: T[] = [];
      for (;;) {
        const { data, error } = await query(out.length, out.length + 999);
        if (error) fail(label, error);
        const batch = (data ?? []) as T[];
        out.push(...batch);
        if (batch.length === 0) return out;
      }
    };
    const [sales, entries] = await Promise.all([
      page<SaleRow>("Could not load sales", (from, to) =>
        client.from("sales").select(SALE_SELECT).eq("sold_at", date).order("id").range(from, to),
      ),
      page<FinanceRow>("Could not load the cash book", (from, to) =>
        client
          .from("finance_entries")
          .select("*")
          .eq("entry_date", date)
          .order("id")
          .range(from, to),
      ),
    ]);
    return { sales: sales.map(toSale), entries: entries.map(toFinanceEntry) };
  }

  const snapshot = readSnapshot();
  return {
    sales: snapshot.sales.filter((sale) => sale.soldAt === date),
    entries: snapshot.financeEntries.filter((entry) => entry.entryDate === date),
  };
}

export interface CashUpRecord {
  cashDate: string;
  openingFloat: number;
  cashIn: number;
  cashOut: number;
  expectedCash: number;
  countedCash: number;
  difference: number;
  note: string;
  updatedAt: string;
}

type CashUpRow = {
  cash_date: string;
  opening_float: number | string;
  cash_in: number | string;
  cash_out: number | string;
  expected_cash: number | string;
  counted_cash: number | string;
  difference: number | string;
  note: string | null;
  updated_at: string;
};

const toCashUp = (row: CashUpRow): CashUpRecord => ({
  cashDate: row.cash_date,
  openingFloat: Number(row.opening_float),
  cashIn: Number(row.cash_in),
  cashOut: Number(row.cash_out),
  expectedCash: Number(row.expected_cash),
  countedCash: Number(row.counted_cash),
  difference: Number(row.difference),
  note: row.note ?? "",
  updatedAt: row.updated_at,
});

/** The saved drawer count for a day, if any. Cloud mode only (null offline). */
export async function getCashUp(date: string): Promise<CashUpRecord | null> {
  if (!usingCloud || !supabase) return null;
  const { data, error } = await supabase
    .from("cash_ups")
    .select("*")
    .eq("cash_date", date)
    .maybeSingle();
  if (error) fail("Could not load the cash up", error);
  return data ? toCashUp(data as CashUpRow) : null;
}

/** Save (or replace) the drawer count for a day, so the nightly summary can report it. */
export async function saveCashUp(
  input: Omit<CashUpRecord, "difference" | "updatedAt">,
): Promise<CashUpRecord> {
  if (!usingCloud || !supabase)
    throw new Error("Saving the cash up needs the cloud (Supabase) mode");
  const { data, error } = await supabase
    .from("cash_ups")
    .upsert(
      {
        cash_date: input.cashDate,
        opening_float: round2(input.openingFloat),
        cash_in: round2(input.cashIn),
        cash_out: round2(input.cashOut),
        expected_cash: round2(input.expectedCash),
        counted_cash: round2(input.countedCash),
        note: input.note.trim() || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "cash_date" },
    )
    .select("*")
    .single();
  if (error) fail("Could not save the cash up", error);
  return toCashUp(data as CashUpRow);
}

export async function addFinanceEntry(input: FinanceEntryInput): Promise<FinanceEntry> {
  if (input.amount <= 0) throw new Error("Amount must be greater than zero");

  if (usingCloud && supabase) {
    const { data, error } = await supabase
      .from("finance_entries")
      .insert({
        entry_date: input.entryDate,
        kind: input.kind,
        description: input.description.trim(),
        category: input.category,
        amount: input.amount,
        method: input.method,
        source: "manual",
      })
      .select("*")
      .single();
    if (error) fail("Could not save the entry", error);
    return toFinanceEntry(data as FinanceRow);
  }

  return mutate((snapshot) => {
    const entry: FinanceEntry = {
      id: newId("fe"),
      entryDate: input.entryDate,
      kind: input.kind,
      description: input.description.trim(),
      category: input.category,
      amount: round2(input.amount),
      method: input.method,
      source: "manual",
      saleId: null,
      createdAt: new Date().toISOString(),
    };
    snapshot.financeEntries.unshift(entry);
    return entry;
  });
}

export async function deleteFinanceEntry(id: string): Promise<void> {
  if (usingCloud && supabase) {
    const { error } = await supabase.from("finance_entries").delete().eq("id", id);
    if (error) fail("Could not delete the entry", error);
    return;
  }

  mutate((snapshot) => {
    const index = snapshot.financeEntries.findIndex((entry) => entry.id === id);
    if (index >= 0) snapshot.financeEntries.splice(index, 1);
  });
}

// ──────────────────────────────── summary ─────────────────────────────────

/** Compute the summary locally so both backends agree on the numbers. */
export function summarise(
  stockItems: StockItem[],
  sales: Sale[],
  financeEntries: FinanceEntry[],
): ShopSummary {
  const live = sales.filter((sale) => sale.status === "confirmed");

  const revenue = round2(live.reduce((sum, sale) => sum + sale.subtotal - sale.discount, 0));
  const deliveryCharged = round2(live.reduce((sum, sale) => sum + sale.deliveryFee, 0));
  const billed = round2(live.reduce((sum, sale) => sum + sale.total, 0));
  const collected = round2(live.reduce((sum, sale) => sum + sale.paid, 0));
  const outstanding = round2(live.reduce((sum, sale) => sum + balanceOwed(sale), 0));
  const withCouriers = round2(live.reduce((sum, sale) => sum + courierDue(sale), 0));
  const cogs = round2(
    live.reduce(
      (sum, sale) => sum + sale.items.reduce((line, item) => line + item.qty * item.unitCost, 0),
      0,
    ),
  );

  const cashIn = round2(
    financeEntries.filter((e) => e.kind === "income").reduce((sum, e) => sum + e.amount, 0),
  );
  const cashOut = round2(
    financeEntries.filter((e) => e.kind === "expense").reduce((sum, e) => sum + e.amount, 0),
  );
  const inventorySpend = round2(
    financeEntries
      .filter((e) => e.kind === "expense" && e.category === "Inventory")
      .reduce((sum, e) => sum + e.amount, 0),
  );
  // Inventory purchases are already accounted for through COGS, and refunds
  // belong to cancelled sales whose revenue is excluded — counting either here
  // would understate profit twice.
  const runningCosts = round2(
    financeEntries
      .filter((e) => e.kind === "expense" && isRunningCost(e.category))
      .reduce((sum, e) => sum + e.amount, 0),
  );

  const active = stockItems.filter((item) => !item.archived);
  const unitsLeft = active.reduce((sum, item) => sum + Math.max(stockLeft(item), 0), 0);
  const stockValue = round2(
    active.reduce((sum, item) => sum + Math.max(stockLeft(item), 0) * item.cost, 0),
  );
  const potentialSales = round2(
    active.reduce((sum, item) => sum + Math.max(stockLeft(item), 0) * item.price, 0),
  );
  const lowStockCount = lowStockProducts(stockItems).length;

  return {
    revenue,
    deliveryCharged,
    billed,
    collected,
    outstanding,
    withCouriers,
    cogs,
    grossProfit: round2(revenue - cogs),
    runningCosts,
    netProfit: round2(revenue - cogs - runningCosts),
    cashIn,
    cashOut,
    cashOnHand: round2(cashIn - cashOut),
    inventorySpend,
    unitsLeft,
    stockValue,
    potentialSales,
    lowStockCount,
  };
}

export interface ShopData {
  stockItems: StockItem[];
  sales: Sale[];
  financeEntries: FinanceEntry[];
  summary: ShopSummary;
}

/** One call for dashboard-style pages that need everything at once. */
export async function loadShopData(): Promise<ShopData> {
  const [stockItems, sales, financeEntries] = await Promise.all([
    listStockItems(true),
    listSales(1000),
    listFinanceEntries(2000),
  ]);
  return {
    stockItems,
    sales,
    financeEntries,
    summary: summarise(stockItems, sales, financeEntries),
  };
}

// ──────────────────────────── backup / restore ────────────────────────────

export async function exportBackup(): Promise<string> {
  const { stockItems, sales, financeEntries } = await loadShopData();
  return JSON.stringify(
    { exportedAt: new Date().toISOString(), stockItems, sales, financeEntries },
    null,
    2,
  );
}

/** Restore a JSON backup. Local backend only — cloud data is restored via Supabase. */
export function restoreLocalBackup(json: string): void {
  const parsed = JSON.parse(json) as Partial<PosSnapshot>;
  replaceSnapshot({
    version: 1,
    stockItems: parsed.stockItems ?? [],
    sales: parsed.sales ?? [],
    financeEntries: parsed.financeEntries ?? [],
    movements: parsed.movements ?? [],
  });
}

export function resetLocalData(): void {
  resetToSeed();
}

export function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const escape = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [
    headers.join(","),
    ...rows.map((row) => headers.map((header) => escape(row[header])).join(",")),
  ].join("\n");
}

export function downloadFile(filename: string, content: string, type = "text/plain"): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
