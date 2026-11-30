// Server-only: the nightly Telegram summary (sales, cash, cash up, checks,
// low stock, deliveries still to send, money owed) plus a JSON backup of the
// shop's data, sent to Telegram and kept in the private "backups" bucket.
// Runs from the Vercel cron at /api/cron/daily-summary, or on demand from
// Reports and the Telegram bot.
import { gzipSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lowStockProducts, type StockItem } from "@/lib/pos/types";
import { getEnv, shopToday, shopYesterday } from "./supabaseAdmin";
import { cashUpLines, getCashUp, reconciliationLines, runReconciliation } from "./reconciliation";
import { escapeHtml, sendAdminTelegram, sendAdminTelegramDocument } from "./telegram";

const money = (value: number) => `$${(Number.isFinite(value) ? value : 0).toFixed(2)}`;
const round2 = (value: number) => Math.round(value * 100) / 100;

type SaleRow = {
  id: string;
  code: string;
  sold_at: string;
  customer_name: string;
  channel: string;
  delivery_method: string;
  delivery_status: string;
  status: string;
  total: number | string;
  paid: number | string;
  /** Set after migration 20261130090000 (cash on delivery). */
  cod_status?: string | null;
};

type FinanceRow = {
  kind: "income" | "expense";
  category: string;
  amount: number | string;
  method: string;
};

type StockRow = {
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
};

type PageResult = {
  data: unknown[] | null;
  error: { message: string; code?: string } | null;
  count?: number | null;
};

/**
 * Every row of a query, page by page. Supabase caps each response at the
 * project's max_rows (1000 by default), so a single select silently stops
 * there. `page(from, to)` must return a query with a stable `.order()`, and
 * should ask for `{ count: "exact" }` so a short read is caught.
 */
export async function allRows<T>(
  label: string,
  page: (from: number, to: number) => PromiseLike<PageResult>,
): Promise<T[]> {
  const out: T[] = [];
  let expected: number | null = null;
  // Ask for 1000 at a time; if the project allows fewer, advance by what came back.
  for (;;) {
    const { data, error, count } = await page(out.length, out.length + 999);
    if (error) throw Object.assign(new Error(`${label}: ${error.message}`), { code: error.code });
    if (expected === null && typeof count === "number") expected = count;
    const batch = (data ?? []) as T[];
    out.push(...batch);
    if (batch.length === 0 || (expected !== null && out.length >= expected)) break;
  }
  if (expected !== null && out.length < expected) {
    throw new Error(`${label}: read ${out.length} of ${expected} rows`);
  }
  return out;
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
    productId: row.product_id,
  };
}

const SALE_COLUMNS =
  "id, code, sold_at, customer_name, channel, delivery_method, delivery_status, status, total, paid";

/** Confirmed sales that still need delivering or paying, plus the low-stock list. */
export async function loadOpenWork(supabase: SupabaseClient) {
  const [openSales, stock] = await Promise.all([
    allRows<SaleRow>("open sales", (from, to) =>
      supabase
        // "*" so this still works before the cod_status column exists.
        .from("sales")
        .select("*", { count: "exact" })
        .eq("status", "confirmed")
        .order("id")
        .range(from, to),
    ),
    allRows<StockRow>("stock", (from, to) =>
      supabase
        .from("stock_items")
        .select("*", { count: "exact" })
        .eq("archived", false)
        .order("id")
        .range(from, to),
    ),
  ]);
  const toSend = openSales
    .filter((sale) => sale.delivery_status === "preparing" && sale.delivery_method !== "Pickup")
    .sort((a, b) => b.sold_at.localeCompare(a.sold_at));
  const balance = (sale: SaleRow) => Number(sale.total) - Number(sale.paid);
  // A delivered COD sale is owed by the courier, not the customer.
  const withCourier = openSales.filter(
    (sale) => sale.cod_status === "with_courier" && balance(sale) > 0.004,
  );
  const owing = openSales
    .filter((sale) => sale.cod_status !== "with_courier" && balance(sale) > 0.004)
    .sort((a, b) => b.sold_at.localeCompare(a.sold_at));
  const owed = round2(owing.reduce((sum, sale) => sum + balance(sale), 0));
  const courierCash = round2(withCourier.reduce((sum, sale) => sum + balance(sale), 0));
  const stockItems = stock.map(toStockItem);
  return {
    toSend,
    owing,
    owed,
    withCourier,
    courierCash,
    stockItems,
    low: lowStockProducts(stockItems),
  };
}

export async function buildDailySummary(
  supabase: SupabaseClient,
  date = shopToday(),
): Promise<string> {
  const [daySales, entries, open, paidOrders, checks, cashUp] = await Promise.all([
    allRows<SaleRow>("sales", (from, to) =>
      supabase
        .from("sales")
        .select(SALE_COLUMNS, { count: "exact" })
        .eq("sold_at", date)
        .order("id")
        .range(from, to),
    ),
    allRows<FinanceRow>("cash book", (from, to) =>
      supabase
        .from("finance_entries")
        .select("id, kind, category, amount, method", { count: "exact" })
        .eq("entry_date", date)
        .order("id")
        .range(from, to),
    ),
    loadOpenWork(supabase),
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("status", "paid")
      .then(({ count }) => count ?? 0),
    // The checks need the 20261129140000 migration; the summary still goes out without it.
    runReconciliation(supabase).then(
      (result) => reconciliationLines(result),
      (error: unknown) => [
        `<b>Checks:</b> not available (${escapeHtml(error instanceof Error ? error.message : error)})`,
      ],
    ),
    getCashUp(supabase, date).then(
      (row) => cashUpLines(row),
      () => [] as string[],
    ),
  ]);

  const live = daySales.filter((sale) => sale.status === "confirmed");
  const cancelled = daySales.length - live.length;
  const billed = round2(live.reduce((sum, sale) => sum + Number(sale.total), 0));
  const byChannel = new Map<string, number>();
  for (const sale of live) byChannel.set(sale.channel, (byChannel.get(sale.channel) ?? 0) + 1);

  const collected = new Map<string, number>();
  let cashIn = 0;
  let cashOut = 0;
  let expenses = 0;
  let refunds = 0;
  for (const entry of entries) {
    const amount = Number(entry.amount);
    if (entry.kind === "income")
      collected.set(entry.method, round2((collected.get(entry.method) ?? 0) + amount));
    if (entry.method === "cash") {
      if (entry.kind === "income") cashIn += amount;
      else cashOut += amount;
    }
    if (entry.kind === "expense") {
      if (entry.category === "Refund") refunds += amount;
      else expenses += amount;
    }
  }

  const { toSend, owing, owed, withCourier, courierCash, low } = open;
  const base = (getEnv("APP_URL") || getEnv("VITE_APP_URL"))?.replace(/\/$/, "");
  const lines: Array<string | null> = [
    `🌙 <b>Daily summary · ${escapeHtml(date)}</b>`,
    "",
    `<b>Sales:</b> ${live.length} · billed ${money(billed)}`,
    byChannel.size
      ? [...byChannel.entries()]
          .map(([channel, count]) => `${escapeHtml(channel)} ${count}`)
          .join(" · ")
      : null,
    cancelled > 0 ? `Cancelled: ${cancelled}` : null,
    "",
    "<b>Money in:</b>",
    ...(collected.size
      ? [...collected.entries()].map(
          ([method, amount]) => `• ${escapeHtml(method)}: ${money(amount)}`,
        )
      : ["• nothing"]),
    `<b>Cash drawer:</b> +${money(cashIn)} / −${money(cashOut)} = ${money(cashIn - cashOut)}`,
    ...cashUp,
    expenses > 0 ? `Expenses: ${money(expenses)}` : null,
    refunds > 0 ? `Refunds: ${money(refunds)}` : null,
    "",
    ...checks,
    "",
    `<b>To send:</b> ${toSend.length} deliver${toSend.length === 1 ? "y" : "ies"} not sent` +
      (paidOrders
        ? ` · ${paidOrders} paid online order${paidOrders === 1 ? "" : "s"} to pack`
        : ""),
    ...toSend
      .slice(0, 8)
      .map((sale) => `• ${escapeHtml(sale.code)} ${escapeHtml(sale.customer_name)}`),
    "",
    `<b>Owed by customers:</b> ${money(owed)} (${owing.length})`,
    withCourier.length
      ? `<b>Cash with couriers:</b> ${money(courierCash)} (${withCourier.length} COD deliver${withCourier.length === 1 ? "y" : "ies"} not handed over)`
      : null,
    "",
    `<b>Low stock:</b> ${low.length} product${low.length === 1 ? "" : "s"}`,
    ...low
      .slice(0, 10)
      .map(
        (product) =>
          `• ${escapeHtml(product.name)} — ${product.left <= 0 ? "SOLD OUT" : `${product.left} left`}` +
          (product.soldOutVariants.length && product.left > 0
            ? ` (out: ${escapeHtml(product.soldOutVariants.join(", "))})`
            : ""),
      ),
    low.length > 10 ? `…and ${low.length - 10} more` : null,
    base ? `\n<a href="${escapeHtml(`${base}/admin`)}">Open the dashboard</a>` : null,
  ];
  return lines
    .filter((line): line is string => line !== null)
    .filter((line, index, all) => line !== "" || (all[index - 1] ?? "") !== "")
    .join("\n")
    .trim();
}

// ── Backup ───────────────────────────────────────────────────

/** Tables in the backup: [JSON key, table, required]. Optional tables may not exist yet. */
const BACKUP_TABLES: Array<[string, string, boolean]> = [
  ["stockItems", "stock_items", true],
  ["products", "products", true],
  ["productSets", "product_sets", false],
  ["collections", "collections", false],
  ["sales", "sales", true],
  ["saleItems", "sale_items", true],
  ["financeEntries", "finance_entries", true],
  ["orders", "orders", true],
  ["payments", "payments", false],
  ["stockMovements", "stock_movements", true],
  ["cashUps", "cash_ups", false],
  ["suppliers", "suppliers", false],
  ["stocktakes", "stocktakes", false],
  ["stocktakeLines", "stocktake_lines", false],
  ["couriers", "couriers", false],
  ["codRemittances", "cod_remittances", false],
  ["siteContent", "site_content", false],
];

/** Postgres / PostgREST "table does not exist" codes. */
const MISSING_TABLE = new Set(["42P01", "PGRST205", "PGRST200"]);

export interface Backup {
  json: string;
  counts: Record<string, number>;
  skipped: string[];
}

/** Full JSON copy of the shop data, read page by page so nothing is cut off. */
export async function buildBackup(supabase: SupabaseClient): Promise<Backup> {
  const counts: Record<string, number> = {};
  const skipped: string[] = [];
  const tables: Record<string, Record<string, unknown>[]> = {};

  await Promise.all(
    BACKUP_TABLES.map(async ([key, table, required]) => {
      try {
        tables[key] = await allRows<Record<string, unknown>>(table, (from, to) =>
          supabase.from(table).select("*", { count: "exact" }).order("id").range(from, to),
        );
        counts[key] = tables[key].length;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (!required && code && MISSING_TABLE.has(code)) {
          skipped.push(table);
          return;
        }
        throw error;
      }
    }),
  );

  // Same shape as before for `sales`: each sale carries its sale_items.
  const itemsBySale = new Map<string, Record<string, unknown>[]>();
  for (const item of tables.saleItems ?? []) {
    const saleId = String(item.sale_id);
    itemsBySale.set(saleId, [...(itemsBySale.get(saleId) ?? []), item]);
  }
  const sales = (tables.sales ?? []).map((sale) => ({
    ...sale,
    sale_items: itemsBySale.get(String(sale.id)) ?? [],
  }));
  const { saleItems: _saleItems, ...rest } = tables;

  const json = JSON.stringify(
    { exportedAt: new Date().toISOString(), version: 2, counts, ...rest, sales },
    null,
    1,
  );
  return { json, counts, skipped };
}

const BACKUP_BUCKET = "backups";
const BACKUP_FOLDER = "daily";
/** Days of backups kept in storage. */
export const BACKUP_KEEP_DAYS = 35;
/** Telegram bots can send files up to 50 MB; stay well under it. */
const TELEGRAM_MAX_BYTES = 45 * 1024 * 1024;

/** Save a gzipped copy in the private bucket and delete copies older than BACKUP_KEEP_DAYS. */
async function storeBackup(
  supabase: SupabaseClient,
  date: string,
  gz: Uint8Array,
): Promise<string> {
  const path = `${BACKUP_FOLDER}/billiegrace-backup-${date}.json.gz`;
  const bucket = supabase.storage.from(BACKUP_BUCKET);
  const { error } = await bucket.upload(path, gz, {
    contentType: "application/gzip",
    upsert: true,
  });
  if (error) throw new Error(`Backup storage: ${error.message}`);

  const cutoff = new Date(`${date}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - BACKUP_KEEP_DAYS);
  const cutoffDate = cutoff.toISOString().slice(0, 10);
  const { data: files } = await bucket.list(BACKUP_FOLDER, { limit: 1000 });
  const old = (files ?? [])
    .map((file) => file.name)
    .filter((name) => {
      const match = /(\d{4}-\d{2}-\d{2})/.exec(name);
      return match !== null && match[1] < cutoffDate;
    })
    .map((name) => `${BACKUP_FOLDER}/${name}`);
  if (old.length) await bucket.remove(old);
  return path;
}

export interface BackupResult {
  /** Sent to every admin chat. */
  telegram: boolean;
  /** Path in the "backups" bucket, or null when saving failed. */
  stored: string | null;
  error: string | null;
}

/** Build the backup, keep it in storage and send it to Telegram. Never throws. */
export async function sendBackup(supabase: SupabaseClient, date: string): Promise<BackupResult> {
  let backup: Backup;
  try {
    backup = await buildBackup(supabase);
  } catch (error) {
    console.error("[backup] build failed:", error);
    return {
      telegram: false,
      stored: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const gz = gzipSync(Buffer.from(backup.json, "utf8"));
  let stored: string | null = null;
  let storeError: string | null = null;
  try {
    stored = await storeBackup(supabase, date, gz);
  } catch (error) {
    console.error("[backup] storage failed:", error);
    storeError = error instanceof Error ? error.message : String(error);
  }

  const total = Object.values(backup.counts).reduce((sum, n) => sum + n, 0);
  const caption = [
    `Backup ${date}: ${total} rows`,
    `(${backup.counts.sales ?? 0} sales, ${backup.counts.financeEntries ?? 0} cash book, ${backup.counts.stockItems ?? 0} stock, ${backup.counts.orders ?? 0} orders).`,
    stored
      ? `Also saved in Supabase Storage → backups (kept ${BACKUP_KEEP_DAYS} days).`
      : `❗ Not saved in storage: ${storeError}`,
    backup.skipped.length ? `Not set up yet: ${backup.skipped.join(", ")}.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  // Plain JSON opens on a phone; switch to .gz only when the file is too big for Telegram.
  const plain = Buffer.byteLength(backup.json, "utf8") <= TELEGRAM_MAX_BYTES;
  const telegram =
    plain || gz.byteLength <= TELEGRAM_MAX_BYTES
      ? await sendAdminTelegramDocument(
          plain ? `billiegrace-backup-${date}.json` : `billiegrace-backup-${date}.json.gz`,
          plain ? backup.json : gz,
          caption,
          plain ? "application/json" : "application/gzip",
        )
      : false;
  return { telegram, stored, error: storeError };
}

/**
 * The shop day a scheduled report should cover. The cron runs at 00:00 in
 * Phnom Penh (and Vercel may start it up to an hour late), so in the morning
 * that is the day that just ended; from midday on it is today.
 */
export function reportDateFor(today: string, hour: number): string {
  return hour >= 12 ? today : shopYesterday(today);
}

/** Send the summary and backup for `date` (default today) to every admin chat. */
export async function sendDailySummary(
  supabase: SupabaseClient,
  options: { backup?: boolean; date?: string } = {},
): Promise<{ summary: boolean; backup: boolean | null; stored: string | null }> {
  const date = options.date ?? shopToday();
  const summary = await sendAdminTelegram(await buildDailySummary(supabase, date));
  if (options.backup === false) return { summary, backup: null, stored: null };
  const result = await sendBackup(supabase, date);
  return { summary, backup: result.telegram && result.stored !== null, stored: result.stored };
}
