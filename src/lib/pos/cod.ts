/** Cash on delivery: couriers and the cash they hand over. */
import { cloud, cloudFail } from "./cloud";
import type { Sale } from "./types";

export interface Courier {
  id: string;
  name: string;
  phone: string;
  note: string;
  archived: boolean;
}

export interface CodRemittance {
  id: string;
  courierId: string;
  courierName: string;
  remittedOn: string;
  saleCount: number;
  amountDue: number;
  fee: number;
  cashReceived: number;
  method: string;
  note: string;
  createdAt: string;
}

interface CourierRow {
  id: string;
  name: string;
  phone: string;
  note: string | null;
  archived: boolean;
}

interface RemittanceRow {
  id: string;
  courier_id: string;
  remitted_on: string;
  sale_count: number;
  amount_due: number | string;
  fee: number | string;
  cash_received: number | string;
  method: string;
  note: string | null;
  created_at: string;
  couriers?: { name: string } | null;
}

function toCourier(row: CourierRow): Courier {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    note: row.note ?? "",
    archived: row.archived,
  };
}

function toRemittance(row: RemittanceRow): CodRemittance {
  return {
    id: row.id,
    courierId: row.courier_id,
    courierName: row.couriers?.name ?? "Courier",
    remittedOn: row.remitted_on,
    saleCount: row.sale_count,
    amountDue: Number(row.amount_due),
    fee: Number(row.fee),
    cashReceived: Number(row.cash_received),
    method: row.method,
    note: row.note ?? "",
    createdAt: row.created_at,
  };
}

export async function listCouriers(includeArchived = false): Promise<Courier[]> {
  let query = cloud().from("couriers").select("*").order("name");
  if (!includeArchived) query = query.eq("archived", false);
  const { data, error } = await query;
  if (error) cloudFail("Could not load couriers", error);
  return (data as CourierRow[]).map(toCourier);
}

export async function saveCourier(
  input: { name: string; phone?: string; note?: string; archived?: boolean },
  id?: string,
): Promise<Courier> {
  if (!id && !input.name.trim()) throw new Error("Enter the courier's name");
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name !== undefined) row.name = input.name.trim();
  if (input.phone !== undefined) row.phone = input.phone.trim();
  if (input.note !== undefined) row.note = input.note.trim() || null;
  if (input.archived !== undefined) row.archived = input.archived;
  const query = id
    ? cloud().from("couriers").update(row).eq("id", id)
    : cloud().from("couriers").insert(row);
  const { data, error } = await query.select("*").single();
  if (error) {
    if (error.code === "23505") throw new Error("A courier with that name already exists");
    cloudFail("Could not save the courier", error);
  }
  return toCourier(data as CourierRow);
}

export async function listRemittances(limit = 60): Promise<CodRemittance[]> {
  const { data, error } = await cloud()
    .from("cod_remittances")
    .select("*, couriers(name)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) cloudFail("Could not load handovers", error);
  return (data as RemittanceRow[]).map(toRemittance);
}

export interface RemittanceInput {
  courierId: string;
  saleIds: string[];
  /** What the courier keeps (their delivery fees). Posted as a Delivery expense. */
  fee: number;
  method: string;
  note?: string;
}

/** The courier hands over the cash for these deliveries. Posts it to the cash book. */
export async function recordRemittance(input: RemittanceInput): Promise<CodRemittance> {
  if (!input.saleIds.length) throw new Error("Pick at least one delivery");
  if (!Number.isFinite(input.fee) || input.fee < 0) throw new Error("Enter a valid courier fee");
  const { data, error } = await cloud().rpc("record_cod_remittance", {
    p_courier: input.courierId,
    p_sales: input.saleIds,
    p_fee: input.fee,
    p_method: input.method,
    p_note: input.note ?? null,
  });
  if (error) cloudFail("Could not record the handover", error);
  return toRemittance(data as RemittanceRow);
}

export interface FailedDeliveryInput {
  saleId: string;
  /** What the courier charges for the failed trip. Posted as a Delivery expense. */
  fee: number;
  feeMethod: string;
  courierId?: string | null;
  /** Keep the customer's deposit instead of refunding it. */
  keepDeposit: boolean;
  note?: string;
}

/**
 * The courier brought the parcel back: cancel the sale (stock back on the
 * shelf), mark it returned, record the fee, and cancel its online order.
 */
export async function failDelivery(input: FailedDeliveryInput): Promise<void> {
  if (!Number.isFinite(input.fee) || input.fee < 0) throw new Error("Enter a valid courier fee");
  const { error } = await cloud().rpc("fail_delivery", {
    p_sale: input.saleId,
    p_fee: input.fee,
    p_fee_method: input.feeMethod,
    p_courier: input.courierId ?? null,
    p_keep_deposit: input.keepDeposit,
    p_note: input.note ?? null,
  });
  if (error) {
    if (/fail_delivery/.test(error.message) || error.code === "PGRST202") {
      throw new Error(
        "Could not record the return: run the Supabase migration 20261201090000_failed_delivery_stock_aging.sql first",
      );
    }
    cloudFail("Could not record the return", error);
  }
}

/** A delivery sale can be returned by the courier until they've handed over its cash. */
export function canFailDelivery(sale: Sale): boolean {
  return (
    sale.status === "confirmed" &&
    sale.codStatus !== "remitted" &&
    (sale.deliveryMethod !== "Pickup" || Boolean(sale.orderId))
  );
}
