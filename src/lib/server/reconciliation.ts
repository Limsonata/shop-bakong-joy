// Server-only: daily cross-checks of the books (see the SQL function
// public.reconciliation_check in 20261129140000_reconciliation_and_backups.sql)
// plus the saved drawer count. Used by the nightly summary and the bot's /check.
import type { SupabaseClient } from "@supabase/supabase-js";
import { escapeHtml } from "./telegram";

type Check<T> = { count: number; rows: T[] };

export interface ReconciliationResult {
  since: string;
  money: Check<{ code: string; sold_at: string; status: string; expected: number; booked: number }>;
  totals: Check<{
    code: string;
    sold_at: string;
    subtotal: number;
    lines: number;
    total: number;
    expected_total: number;
  }>;
  overpaid: Check<{ code: string; sold_at: string; total: number; paid: number }>;
  negative_stock: Check<{
    sku: string;
    name: string;
    size: string;
    color: string;
    left_qty: number;
  }>;
  orders_no_sale: Check<{ ref: string; status: string; payment_method: string; total: number }>;
  sale_bad_order: Check<{ code: string; ref: string; status: string }>;
  payments_unused: Check<{ tran_id: string; amount: number; ref: string; status: string }>;
}

export interface CashUpRow {
  cash_date: string;
  expected_cash: number;
  counted_cash: number;
  difference: number;
}

const money = (value: number) => `$${Number(value).toFixed(2)}`;

export async function runReconciliation(
  supabase: SupabaseClient,
  days = 30,
): Promise<ReconciliationResult> {
  const { data, error } = await supabase.rpc("reconciliation_check", { p_days: days });
  if (error) throw new Error(`Reconciliation failed: ${error.message}`);
  return data as ReconciliationResult;
}

/** The drawer count saved for `date`, or null when nobody counted it. */
export async function getCashUp(supabase: SupabaseClient, date: string): Promise<CashUpRow | null> {
  const { data, error } = await supabase
    .from("cash_ups")
    .select("cash_date, expected_cash, counted_cash, difference")
    .eq("cash_date", date)
    .maybeSingle();
  if (error) throw new Error(`Could not read the cash up: ${error.message}`);
  return (data as CashUpRow | null) ?? null;
}

export function issueCount(result: ReconciliationResult): number {
  return (
    result.money.count +
    result.totals.count +
    result.overpaid.count +
    result.negative_stock.count +
    result.orders_no_sale.count +
    result.sale_bad_order.count +
    result.payments_unused.count
  );
}

function section<T>(
  check: Check<T>,
  title: string,
  line: (row: T) => string,
  shown: number,
): string[] {
  if (check.count === 0) return [];
  const listed = check.rows.slice(0, shown);
  return [
    `❗ <b>${title}:</b> ${check.count}`,
    ...listed.map((row) => `• ${line(row)}`),
    check.count > listed.length ? `…and ${check.count - listed.length} more` : null,
  ].filter((value): value is string => value !== null);
}

/** Telegram HTML lines for the cash-up status of a day. */
export function cashUpLines(cashUp: CashUpRow | null): string[] {
  if (!cashUp) return ["<b>Cash up:</b> not counted. Admin → Sales → Cash up."];
  const diff = Math.round(Number(cashUp.difference) * 100) / 100;
  const verdict =
    Math.abs(diff) < 0.005
      ? "✅ exact"
      : diff > 0
        ? `over ${money(diff)}`
        : `❗ short ${money(-diff)}`;
  return [
    `<b>Cash up:</b> counted ${money(cashUp.counted_cash)}, expected ${money(cashUp.expected_cash)} · ${verdict}`,
  ];
}

/**
 * Telegram HTML lines for the reconciliation result. `shown` is the number of
 * example rows per problem (the nightly summary has less room than /check).
 */
export function reconciliationLines(result: ReconciliationResult, shown = 3): string[] {
  const e = escapeHtml;
  const lines = [
    ...section(
      result.money,
      "Paid amount ≠ cash book",
      (r) =>
        `${e(r.code)} (${e(r.sold_at)}): sale says ${money(r.expected)}, cash book ${money(r.booked)}`,
      shown,
    ),
    ...section(
      result.totals,
      "Sale totals don't add up",
      (r) =>
        `${e(r.code)}: total ${money(r.total)}, should be ${money(r.expected_total)} (lines ${money(r.lines)})`,
      shown,
    ),
    ...section(
      result.overpaid,
      "Paid more than the total",
      (r) => `${e(r.code)}: paid ${money(r.paid)} of ${money(r.total)}`,
      shown,
    ),
    ...section(
      result.negative_stock,
      "Stock below zero",
      (r) =>
        `${e(r.sku)} ${e(r.name)}${r.size ? ` ${e(r.size)}` : ""}${r.color ? ` ${e(r.color)}` : ""}: ${r.left_qty}`,
      shown,
    ),
    ...section(
      result.orders_no_sale,
      "Online orders missing from POS",
      (r) =>
        `${e(r.ref)} (${e(r.status)}, ${e(r.payment_method)}) ${money(r.total)}. Open the order and retry the sync`,
      shown,
    ),
    ...section(
      result.sale_bad_order,
      "POS sales for unpaid/cancelled orders",
      (r) => `${e(r.code)} → order ${e(r.ref)} is ${e(r.status)}`,
      shown,
    ),
    ...section(
      result.payments_unused,
      "KHQR payments on stuck orders",
      (r) => `${money(r.amount)} for ${e(r.ref)} (order ${e(r.status)})`,
      shown,
    ),
  ];
  return lines.length
    ? [`<b>Checks</b> (since ${e(result.since)}):`, ...lines]
    : [`<b>Checks:</b> ✅ sales, cash book, stock and orders agree (since ${e(result.since)})`];
}
