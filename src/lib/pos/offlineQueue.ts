/**
 * Offline till: when the internet drops, sales are kept on this device and
 * sent to Supabase when it comes back.
 *
 * - Every till sale gets its code here (S-YYMMDD-xxxxxx) before it is sent.
 *   sales.code is unique, so sending the same queued sale twice (or a sale
 *   whose reply was lost) can never book it twice.
 * - A queued sale that the server refuses (e.g. the last unit was sold online
 *   meanwhile) is NOT forced through. It stays in the queue marked "failed"
 *   with the reason, and the cashier retries or discards it.
 * - The last stock list is cached, so items can still be found offline.
 *   Queued sales are taken off that cached stock straight away.
 */
import { findSaleByCode, listStockItems, recordSale, usingCloud } from "./store";
import { round2, type Sale, type SaleInput, type StockItem } from "./types";

const QUEUE_KEY = "bg-pos-offline-queue";
const STOCK_KEY = "bg-pos-stock-cache";
const CHANGE_EVENT = "bg-pos-queue-change";

export interface QueuedSale {
  id: string;
  code: string;
  input: SaleInput & { code: string };
  queuedAt: string;
  status: "pending" | "failed";
  error?: string;
  attempts: number;
}

const hasStorage = () => typeof window !== "undefined" && typeof localStorage !== "undefined";

function randomPart(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => "0123456789abcdefghijklmnopqrstuvwxyz"[b % 36]).join("");
}

/** S-YYMMDD-xxxxxx, dated by the sale's shop day. */
export function newSaleCode(soldAt: string): string {
  const [y, m, d] = soldAt.split("-");
  return `S-${(y ?? "").slice(2)}${m ?? ""}${d ?? ""}-${randomPart(6)}`;
}

export function readQueue(): QueuedSale[] {
  if (!hasStorage()) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as QueuedSale[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedSale[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Call `listener` whenever the queue changes (this tab or another). Returns an unsubscribe. */
export function onQueueChange(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === QUEUE_KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** True when the error means "couldn't reach the server", not "the server said no". */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /failed to fetch|load failed|networkerror|network request failed|fetch failed|err_internet_disconnected|timed? ?out/i.test(
    message,
  );
}

// ── Cached stock ─────────────────────────────────────────────

export function cacheStock(items: StockItem[]) {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(STOCK_KEY, JSON.stringify({ at: new Date().toISOString(), items }));
  } catch {
    // Storage full: offline search just won't have the newest list.
  }
}

export function readCachedStock(): { at: string; items: StockItem[] } | null {
  if (!hasStorage()) return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(STOCK_KEY) ?? "null");
    return parsed && Array.isArray(parsed.items) ? parsed : null;
  } catch {
    return null;
  }
}

/** Take the queued sale's units off the cached stock, so they aren't sold twice offline. */
function deductCachedStock(input: SaleInput) {
  const cached = readCachedStock();
  if (!cached) return;
  const items = cached.items.map((item) => {
    const sold = input.items
      .filter((line) => line.stockItemId === item.id)
      .reduce((sum, line) => sum + line.qty, 0);
    return sold ? { ...item, sold: item.sold + sold } : item;
  });
  cacheStock(items);
}

/**
 * Stock for the till: live when online (and cached for later), otherwise the
 * cached list with queued sales already taken off.
 */
export async function loadTillStock(): Promise<{ items: StockItem[]; cachedAt: string | null }> {
  try {
    const items = await listStockItems();
    if (usingCloud) {
      cacheStock(items);
      // Sales still waiting to sync are not in the live numbers yet.
      for (const queued of readQueue()) deductCachedStock(queued.input);
      return { items: readCachedStock()?.items ?? items, cachedAt: null };
    }
    return { items, cachedAt: null };
  } catch (error) {
    const cached = readCachedStock();
    if (usingCloud && cached && isNetworkError(error))
      return { items: cached.items, cachedAt: cached.at };
    throw error;
  }
}

// ── Saving ───────────────────────────────────────────────────

/** What the receipt shows for a sale that is still in the queue. */
export function provisionalSale(input: SaleInput & { code: string }, queuedAt: string): Sale {
  const subtotal = round2(input.items.reduce((sum, line) => sum + line.qty * line.unitPrice, 0));
  // Same formula as record_sale on the server.
  const total = round2(Math.max(subtotal - input.discount + input.deliveryFee, 0));
  return {
    id: `queued-${input.code}`,
    code: input.code,
    soldAt: input.soldAt,
    customerName: input.customerName.trim() || "Walk-in customer",
    phone: input.phone,
    address: input.address,
    city: input.city,
    channel: input.channel,
    deliveryMethod: input.deliveryMethod,
    deliveryFee: input.deliveryFee,
    deliveryStatus: input.deliveryStatus,
    status: "confirmed",
    subtotal,
    discount: input.discount,
    total,
    paid: round2(input.paid),
    paymentMethod: input.paymentMethod,
    note: input.note,
    createdAt: queuedAt,
    items: input.items.map((line, index) => ({ ...line, id: `${input.code}_${index}` })),
  };
}

/** The server already has this code: was it this sale (a lost reply), or a clash? */
async function alreadySaved(input: SaleInput & { code: string }): Promise<Sale | null> {
  const existing = await findSaleByCode(input.code);
  if (!existing) return null;
  const expected = provisionalSale(input, "");
  return existing.soldAt === input.soldAt && Math.abs(existing.total - expected.total) < 0.005
    ? existing
    : null;
}

const isDuplicateCode = (error: unknown) =>
  /sales_code_key|duplicate key/i.test(error instanceof Error ? error.message : String(error));

/** Send one sale; a duplicate code that matches this sale counts as saved. */
async function send(input: SaleInput & { code: string }): Promise<Sale> {
  try {
    return await recordSale(input);
  } catch (error) {
    if (!isDuplicateCode(error)) throw error;
    const existing = await alreadySaved(input);
    if (existing) return existing;
    // A different sale took this code (very unlikely): send again with a new one.
    return recordSale({ ...input, code: newSaleCode(input.soldAt) });
  }
}

export type SaveResult = { queued: false; sale: Sale } | { queued: true; sale: Sale };

/**
 * Save a till sale. Online: saved now. No connection (cloud mode only): kept
 * in the queue and a provisional sale is returned for the receipt.
 */
export async function saveTillSale(input: SaleInput): Promise<SaveResult> {
  const withCode = { ...input, code: input.code ?? newSaleCode(input.soldAt) };
  if (!usingCloud) return { queued: false, sale: await recordSale(withCode) };
  try {
    return { queued: false, sale: await send(withCode) };
  } catch (error) {
    if (!isNetworkError(error)) throw error;
    const queuedAt = new Date().toISOString();
    writeQueue([
      ...readQueue(),
      {
        id: withCode.code,
        code: withCode.code,
        input: withCode,
        queuedAt,
        status: "pending",
        attempts: 0,
      },
    ]);
    deductCachedStock(withCode);
    return { queued: true, sale: provisionalSale(withCode, queuedAt) };
  }
}

export function discardQueued(id: string) {
  writeQueue(readQueue().filter((item) => item.id !== id));
  // The cached stock still has those units taken off; the next online load fixes it.
}

let flushing: Promise<FlushResult> | null = null;

export interface FlushResult {
  synced: Sale[];
  failed: QueuedSale[];
  /** Still offline; nothing was tried after the first network error. */
  offline: boolean;
}

/**
 * Send queued sales in the order they were made. Stops at the first network
 * error. A sale the server refuses is marked failed and the rest continue.
 * Only one flush runs at a time per tab.
 */
export function flushQueue(options: { includeFailed?: boolean } = {}): Promise<FlushResult> {
  if (flushing) return flushing;
  const run = (async () => {
    const result: FlushResult = { synced: [], failed: [], offline: false };
    for (const item of readQueue()) {
      if (item.status === "failed" && !options.includeFailed) continue;
      try {
        const sale = await send(item.input);
        result.synced.push(sale);
        writeQueue(readQueue().filter((queued) => queued.id !== item.id));
      } catch (error) {
        if (isNetworkError(error)) {
          result.offline = true;
          break;
        }
        const failed: QueuedSale = {
          ...item,
          status: "failed",
          attempts: item.attempts + 1,
          error: error instanceof Error ? error.message : String(error),
        };
        result.failed.push(failed);
        writeQueue(readQueue().map((queued) => (queued.id === item.id ? failed : queued)));
      }
    }
    return result;
  })();
  // Cleared after it settles (not inside the body, which can finish before this assignment).
  flushing = run.finally(() => {
    flushing = null;
  });
  return flushing;
}
