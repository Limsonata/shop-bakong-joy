/**
 * Helpers for back-office features that only exist in the online database
 * (stocktakes, suppliers, couriers, COD handovers). They have no
 * local-only (localStorage) version.
 */
import { isSupabaseConfigured, supabase } from "../supabase";

export const PHASE4_MIGRATION = "20261130090000_stock_suppliers_cod.sql";
export const PHASE6_MIGRATION = "20261202090000_promo_codes_new_arrivals.sql";

export function cloud() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("This needs the online database (Supabase). It is not available offline-only.");
  }
  return supabase;
}

type DbError = { code?: string; message: string } | null;

/** True when the table, column or function is missing because the migration has not run. */
export function isMissingSchema(error: DbError): boolean {
  if (!error) return false;
  return (
    ["PGRST202", "PGRST204", "PGRST205", "42P01", "42703"].includes(error.code ?? "") ||
    /could not find the (table|function)|does not exist/i.test(error.message)
  );
}

export function cloudFail(context: string, error: DbError, migration = PHASE4_MIGRATION): never {
  if (isMissingSchema(error)) {
    throw new Error(`${context}: run the Supabase migration ${migration} first`);
  }
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

/** Read every row of a query in pages of 1000 (PostgREST's default cap). */
export async function allPages<T>(
  context: string,
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: DbError }>,
  max = 20_000,
  migration = PHASE4_MIGRATION,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) cloudFail(context, error, migration);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}
