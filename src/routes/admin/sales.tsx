import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  Ban,
  Banknote,
  ChevronDown,
  ChevronRight,
  Download,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Truck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { LinkifiedText } from "@/components/site/LinkifiedText";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { ReminderButtons } from "@/components/admin/ReminderButtons";
import { FailedDeliveryDialog } from "@/components/admin/FailedDeliveryDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatPrice } from "@/lib/format";
import { endOfDayAlertText, sendOwnerAlert } from "@/lib/pos/alerts";
import {
  printEndOfDayReport,
  printOrShareSaleReceipt,
  type EndOfDayReport,
} from "@/lib/pos/receipt";
import {
  addFinanceEntry,
  addSalePayment,
  cancelSale,
  downloadFile,
  getCashUp,
  listSales,
  loadDay,
  previewReturn,
  returnSaleItems,
  saveCashUp,
  toCsv,
  updateSale,
  usingLocalOnly,
  type CashUpRecord,
} from "@/lib/pos/store";
import { canFailDelivery, listCouriers, type Courier } from "@/lib/pos/cod";
import {
  PAYMENT_METHODS,
  balanceOwed,
  courierDue,
  paymentState,
  localDate,
  round2,
  saleProfit,
  type DeliveryStatus,
  type FinanceEntry,
  type Sale,
} from "@/lib/pos/types";

export const Route = createFileRoute("/admin/sales")({
  head: () => ({ meta: [{ title: "Sales - Admin" }] }),
  component: SalesPage,
});

const DELIVERY_STATUSES: DeliveryStatus[] = ["preparing", "sent", "delivered", "returned"];

/** How many of the most recent sales to load — the list view isn't paginated yet. */
const SALES_LOAD_LIMIT = 300;

const PAYMENT_BADGE: Record<string, string> = {
  paid: "bg-emerald-100 text-emerald-800",
  deposit: "bg-amber-100 text-amber-800",
  unpaid: "bg-red-100 text-red-800",
  courier: "bg-sky-100 text-sky-800",
};

const PAYMENT_LABEL: Record<string, string> = {
  paid: "Paid",
  deposit: "Deposit",
  unpaid: "Not paid",
  courier: "With courier",
};

function SalesPage() {
  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "owing" | "preparing" | "cancelled">("all");
  const [expanded, setExpanded] = useState<string | null>(null);

  const [payTarget, setPayTarget] = useState<Sale | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<string>("cash");
  const [saving, setSaving] = useState(false);

  // ── Return some items from a sale ──
  const [returnTarget, setReturnTarget] = useState<Sale | null>(null);
  const [returnQty, setReturnQty] = useState<Record<string, number>>({});
  const [returnMethod, setReturnMethod] = useState<string>("cash");
  const [returnNote, setReturnNote] = useState("");

  // ── End-of-day cash up (drawer reconciliation) ──
  const [cashUpOpen, setCashUpOpen] = useState(false);
  const [cashDate, setCashDate] = useState(() => localDate());
  const [openingFloat, setOpeningFloat] = useState(() =>
    typeof window !== "undefined" ? (localStorage.getItem("pos-opening-float") ?? "") : "",
  );
  const [countedCash, setCountedCash] = useState("");
  const [financeEntries, setFinanceEntries] = useState<FinanceEntry[]>([]);
  const [cashDaySales, setCashDaySales] = useState<Sale[]>([]);
  const [savedCashUp, setSavedCashUp] = useState<CashUpRecord | null>(null);
  const [cashNote, setCashNote] = useState("");
  const [savingCount, setSavingCount] = useState(false);
  const [cashLoading, setCashLoading] = useState(false);
  const [posting, setPosting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setSales(await listSales(SALES_LOAD_LIMIT));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load sales");
    } finally {
      setLoading(false);
    }
  };

  // Couriers exist once the COD migration has run; until then the COD buttons stay hidden.
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [codCourier, setCodCourier] = useState<Record<string, string>>({});
  const [failTarget, setFailTarget] = useState<Sale | null>(null);

  useEffect(() => {
    void load();
    listCouriers()
      .then(setCouriers)
      .catch(() => setCouriers([]));
  }, []);

  const withCouriers = useMemo(
    () => round2(sales.reduce((sum, sale) => sum + courierDue(sale), 0)),
    [sales],
  );

  /** COD: delivered, the courier collected the balance and will hand it over later. */
  const markWithCourier = async (sale: Sale, courierId: string | null) => {
    try {
      const updated = await updateSale(sale.id, {
        deliveryStatus: "delivered",
        codStatus: "with_courier",
        courierId,
      });
      setSales((current) => current.map((row) => (row.id === sale.id ? updated : row)));
      toast.success(`${sale.code}: ${formatPrice(courierDue(updated))} with the courier`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the sale");
    }
  };

  const undoWithCourier = async (sale: Sale) => {
    try {
      const updated = await updateSale(sale.id, { codStatus: null });
      setSales((current) => current.map((row) => (row.id === sale.id ? updated : row)));
      toast.success(`${sale.code}: back to customer owes`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the sale");
    }
  };

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return sales.filter((sale) => {
      if (filter === "owing" && (sale.status === "cancelled" || balanceOwed(sale) <= 0))
        return false;
      if (filter === "preparing" && sale.deliveryStatus !== "preparing") return false;
      if (filter === "cancelled" && sale.status !== "cancelled") return false;
      if (filter !== "cancelled" && filter !== "all" && sale.status === "cancelled") return false;
      if (!term) return true;
      return [sale.code, sale.customerName, sale.phone, sale.city, ...sale.items.map((i) => i.name)]
        .join(" ")
        .toLowerCase()
        .includes(term);
    });
  }, [sales, search, filter]);

  const totals = useMemo(() => {
    const live = sales.filter((sale) => sale.status === "confirmed");
    return {
      count: live.length,
      billed: round2(live.reduce((sum, sale) => sum + sale.total, 0)),
      collected: round2(live.reduce((sum, sale) => sum + sale.paid, 0)),
      owing: round2(live.reduce((sum, sale) => sum + balanceOwed(sale), 0)),
      owingCount: live.filter((sale) => balanceOwed(sale) > 0).length,
      profit: round2(live.reduce((sum, sale) => sum + saleProfit(sale), 0)),
    };
  }, [sales]);

  const openPayment = (sale: Sale) => {
    setPayTarget(sale);
    setPayAmount(String(balanceOwed(sale)));
    setPayMethod(sale.paymentMethod || "cash");
  };

  const submitPayment = async () => {
    if (!payTarget) return;
    const amount = Number(payAmount);
    if (!Number.isFinite(amount) || amount <= 0) return toast.error("Enter a valid amount");

    setSaving(true);
    try {
      await addSalePayment(payTarget.id, round2(amount), payMethod);
      toast.success(`${formatPrice(amount)} recorded for ${payTarget.code}`);
      setPayTarget(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the payment");
    } finally {
      setSaving(false);
    }
  };

  const changeDelivery = async (sale: Sale, status: DeliveryStatus) => {
    try {
      await updateSale(sale.id, { deliveryStatus: status });
      setSales((current) =>
        current.map((row) => (row.id === sale.id ? { ...row, deliveryStatus: status } : row)),
      );
      toast.success(`${sale.code} marked ${status}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the sale");
    }
  };

  const doCancel = async (sale: Sale) => {
    if (
      !window.confirm(
        `Cancel ${sale.code}? Stock goes back on the shelf and any money received is recorded as a refund.`,
      )
    ) {
      return;
    }
    try {
      await cancelSale(sale.id);
      toast.success(`${sale.code} cancelled`);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not cancel the sale");
    }
  };

  const openReturn = (sale: Sale) => {
    setReturnTarget(sale);
    setReturnQty({});
    setReturnMethod(sale.paymentMethod || "cash");
    setReturnNote("");
  };

  const returnLines = Object.entries(returnQty).map(([saleItemId, qty]) => ({ saleItemId, qty }));
  const returnPreview = returnTarget ? previewReturn(returnTarget, returnLines) : null;

  const submitReturn = async () => {
    if (!returnTarget || !returnPreview || returnPreview.returned <= 0) {
      return toast.error("Choose how many of each item come back");
    }
    setSaving(true);
    try {
      await returnSaleItems(returnTarget.id, returnLines, returnMethod, returnNote);
      toast.success(
        returnPreview.refund > 0
          ? `Return saved. Give back ${formatPrice(returnPreview.refund)}.`
          : "Return saved. Items are back in stock.",
      );
      setReturnTarget(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the return");
    } finally {
      setSaving(false);
    }
  };

  const doPrintReceipt = async (sale: Sale) => {
    try {
      const result = await printOrShareSaleReceipt(sale);
      if (result === "copied") {
        toast.success("Receipt copied — paste it in your printer app or a chat");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not print the receipt");
    }
  };

  const cashUp = useMemo(() => {
    const daySales = cashDaySales.filter(
      (sale) => sale.status === "confirmed" && sale.soldAt === cashDate,
    );
    const float = Number.parseFloat(openingFloat) || 0;
    const byMethod = new Map<string, number>();
    let cashIn = 0;
    let cashOut = 0;
    let refunds = 0;
    for (const entry of financeEntries) {
      if (entry.entryDate !== cashDate) continue;
      byMethod.set(
        entry.method,
        (byMethod.get(entry.method) ?? 0) +
          (entry.kind === "income" ? entry.amount : -entry.amount),
      );
      if (entry.method === "cash") {
        if (entry.kind === "income") cashIn += entry.amount;
        else cashOut += entry.amount;
      }
      if (entry.kind === "expense" && entry.category === "Refund") refunds += entry.amount;
    }
    const counted = countedCash.trim() === "" ? null : Number.parseFloat(countedCash);
    return {
      salesCount: daySales.length,
      billed: round2(daySales.reduce((sum, sale) => sum + sale.total, 0)),
      byMethod: Array.from(byMethod.entries()).sort((a, b) => b[1] - a[1]),
      refunds: round2(refunds),
      float: round2(float),
      cashIn: round2(cashIn),
      cashOut: round2(cashOut),
      expectedCash: round2(float + cashIn - cashOut),
      counted: counted !== null && Number.isFinite(counted) ? round2(counted) : null,
    };
  }, [cashDaySales, financeEntries, cashDate, openingFloat, countedCash]);

  const cashDifference =
    cashUp.counted === null ? null : round2(cashUp.counted - cashUp.expectedCash);

  // Load exactly the chosen day (the page list only holds the latest sales).
  useEffect(() => {
    if (!cashUpOpen) return;
    let cancelled = false;
    setCashLoading(true);
    Promise.all([loadDay(cashDate), getCashUp(cashDate).catch(() => null)])
      .then(([day, saved]) => {
        if (cancelled) return;
        setCashDaySales(day.sales);
        setFinanceEntries(day.entries);
        setSavedCashUp(saved);
        if (saved) {
          setOpeningFloat(String(saved.openingFloat));
          setCountedCash(String(saved.countedCash));
          setCashNote(saved.note);
        } else {
          setCountedCash("");
          setCashNote("");
        }
      })
      .catch((error) => {
        if (!cancelled)
          toast.error(error instanceof Error ? error.message : "Could not load cash movements");
      })
      .finally(() => {
        if (!cancelled) setCashLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cashUpOpen, cashDate]);

  const openCashUp = () => setCashUpOpen(true);

  /** Save the count so the nightly summary and /check can report it. */
  const saveCount = async (): Promise<boolean> => {
    if (cashUp.counted === null || usingLocalOnly) return false;
    try {
      const saved = await saveCashUp({
        cashDate,
        openingFloat: cashUp.float,
        cashIn: cashUp.cashIn,
        cashOut: cashUp.cashOut,
        expectedCash: cashUp.expectedCash,
        countedCash: cashUp.counted,
        note: cashNote,
      });
      setSavedCashUp(saved);
      localStorage.setItem("pos-opening-float", openingFloat);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the count");
      return false;
    }
  };

  const saveCountClick = async () => {
    setSavingCount(true);
    if (await saveCount()) toast.success("Count saved");
    setSavingCount(false);
  };

  const endOfDayReport = (): EndOfDayReport => ({
    date: cashDate,
    salesCount: cashUp.salesCount,
    billed: cashUp.billed,
    collectedByMethod: cashUp.byMethod.map(([method, amount]) => ({ method, amount })),
    refunds: cashUp.refunds,
    openingFloat: cashUp.float,
    cashIn: cashUp.cashIn,
    cashOut: cashUp.cashOut,
    expectedCash: cashUp.expectedCash,
    countedCash: cashUp.counted,
  });

  const printCashUp = () => {
    try {
      localStorage.setItem("pos-opening-float", openingFloat);
      printEndOfDayReport(endOfDayReport());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open the print window");
    }
  };

  const [sendingReport, setSendingReport] = useState(false);
  const sendCashUpToTelegram = async () => {
    setSendingReport(true);
    localStorage.setItem("pos-opening-float", openingFloat);
    if (cashUp.counted !== null) await saveCount();
    const result = await sendOwnerAlert(endOfDayAlertText(endOfDayReport()));
    setSendingReport(false);
    if (result.ok) toast.success("End-of-day report sent to Telegram");
    else toast.error(result.reason ?? "Could not send to Telegram");
  };

  const postDifference = async () => {
    if (cashDifference === null || Math.abs(cashDifference) < 0.005) return;
    setPosting(true);
    try {
      // Keep the real over/short on record before the adjustment evens it out.
      if (!usingLocalOnly && !(await saveCount())) return;
      const entry = await addFinanceEntry({
        entryDate: cashDate,
        kind: cashDifference > 0 ? "income" : "expense",
        description: `Cash up adjustment (${cashDifference > 0 ? "extra cash" : "shortage"})`,
        category: "Other",
        amount: round2(Math.abs(cashDifference)),
        method: "cash",
      });
      setFinanceEntries((current) => [entry, ...current]);
      localStorage.setItem("pos-opening-float", openingFloat);
      toast.success("Adjustment recorded in the cash book");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the adjustment");
    } finally {
      setPosting(false);
    }
  };

  const exportCsv = () => {
    downloadFile(
      `sales-${localDate()}.csv`,
      toCsv(
        sales.flatMap((sale) =>
          sale.items.map((item) => ({
            Code: sale.code,
            Date: sale.soldAt,
            Customer: sale.customerName,
            Phone: sale.phone,
            City: sale.city,
            Item: item.name,
            Size: item.size,
            Qty: item.qty,
            "Unit price": item.unitPrice,
            "Unit cost": item.unitCost,
            "Line total": round2(item.qty * item.unitPrice),
            "Sale total": sale.total,
            Paid: sale.paid,
            Balance: balanceOwed(sale),
            "Delivery fee": sale.deliveryFee,
            "Delivery status": sale.deliveryStatus,
            Status: sale.status,
          })),
        ),
      ),
      "text/csv",
    );
  };

  return (
    <AdminShell
      title="Sales"
      description="Every sale and booking, who still owes money, and what each one earned."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={openCashUp}>
            <Banknote className="mr-2 h-4 w-4" />
            Cash up
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" asChild>
            <Link to="/admin/pos">
              <Plus className="mr-2 h-4 w-4" />
              New sale
            </Link>
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Sales" value={String(totals.count)} hint="Not cancelled" />
        <StatCard label="Billed" value={formatPrice(totals.billed)} hint="Items + delivery" />
        <StatCard
          label="Collected"
          value={formatPrice(totals.collected)}
          hint="Cash actually received"
          tone="good"
        />
        <StatCard
          label="Still owed"
          value={formatPrice(totals.owing)}
          hint={`${totals.owingCount} customer${totals.owingCount === 1 ? "" : "s"}`}
          icon={Wallet}
          tone={totals.owing > 0 ? "warn" : "default"}
        />
      </div>

      <Card className="mt-6">
        <CardContent className="space-y-4 pt-6">
          {sales.length >= SALES_LOAD_LIMIT ? (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Showing the most recent {SALES_LOAD_LIMIT} sales. Older sales exist but aren't loaded
              — narrow your search or export a date range from Money → CSV.
            </p>
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1">
              <Label htmlFor="sales-search" className="text-xs text-muted-foreground">
                Search
              </Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  id="sales-search"
                  className="pl-8"
                  placeholder="Code, customer, phone, item…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Show</Label>
              <Select value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
                <SelectTrigger className="w-[190px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All sales</SelectItem>
                  <SelectItem value="owing">Money still owed</SelectItem>
                  <SelectItem value="preparing">To prepare / send</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {loading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Loading sales…</p>
          ) : visible.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              No sales match this filter.
            </p>
          ) : (
            <ul className="divide-y">
              {visible.map((sale) => {
                const owed = balanceOwed(sale);
                const state = paymentState(sale);
                const isOpen = expanded === sale.id;
                return (
                  <li key={sale.id} className="py-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setExpanded(isOpen ? null : sale.id)}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left"
                        aria-expanded={isOpen}
                      >
                        {isOpen ? (
                          <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs text-muted-foreground">
                              {sale.code}
                            </span>
                            <span className="font-medium">{sale.customerName}</span>
                            {sale.status === "cancelled" ? (
                              <Badge variant="outline" className="text-muted-foreground">
                                cancelled
                              </Badge>
                            ) : (
                              <Badge className={`border-transparent ${PAYMENT_BADGE[state]}`}>
                                {PAYMENT_LABEL[state]}
                              </Badge>
                            )}
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {sale.soldAt} · {sale.items.length} item
                            {sale.items.length > 1 ? "s" : ""} ·{" "}
                            {sale.items.map((item) => item.name).join(", ")}
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className="font-semibold tabular-nums">{formatPrice(sale.total)}</p>
                          {owed > 0 && sale.status === "confirmed" ? (
                            <p className="text-xs text-amber-700">owes {formatPrice(owed)}</p>
                          ) : courierDue(sale) > 0 ? (
                            <p className="text-xs text-sky-700">
                              courier has {formatPrice(courierDue(sale))}
                            </p>
                          ) : (
                            <p className="text-xs text-emerald-600">
                              +{formatPrice(saleProfit(sale))} profit
                            </p>
                          )}
                        </div>
                        {sale.status === "confirmed" ? (
                          <div className="flex items-center gap-1">
                            {owed > 0 ? (
                              <Button size="sm" variant="outline" onClick={() => openPayment(sale)}>
                                Take payment
                              </Button>
                            ) : null}
                            <Select
                              value={sale.deliveryStatus}
                              onValueChange={(value) =>
                                changeDelivery(sale, value as DeliveryStatus)
                              }
                            >
                              <SelectTrigger className="h-8 w-[130px] text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {DELIVERY_STATUSES.map((status) => (
                                  <SelectItem key={status} value={status}>
                                    {status}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {isOpen ? (
                      <div className="mt-3 grid grid-cols-1 gap-4 rounded-md bg-muted/40 p-3 md:grid-cols-2">
                        <div>
                          <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">
                            Items
                          </p>
                          <ul className="space-y-1 text-sm">
                            {sale.items.map((item) => (
                              <li key={item.id} className="flex justify-between gap-2">
                                <span>
                                  {item.name}
                                  {item.size ? ` · ${item.size}` : ""}
                                  {item.color ? ` · ${item.color}` : ""} × {item.qty}
                                  {item.returnedQty ? (
                                    <span className="text-xs text-muted-foreground">
                                      {" "}
                                      ({item.returnedQty} returned)
                                    </span>
                                  ) : null}
                                </span>
                                <span className="tabular-nums">
                                  {formatPrice(item.qty * item.unitPrice)}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <dl className="mt-2 space-y-0.5 border-t pt-2 text-sm">
                            <div className="flex justify-between">
                              <dt className="text-muted-foreground">Items</dt>
                              <dd className="tabular-nums">{formatPrice(sale.subtotal)}</dd>
                            </div>
                            {sale.discount > 0 ? (
                              <div className="flex justify-between">
                                <dt className="text-muted-foreground">Discount</dt>
                                <dd className="tabular-nums">−{formatPrice(sale.discount)}</dd>
                              </div>
                            ) : null}
                            {sale.deliveryFee > 0 ? (
                              <div className="flex justify-between">
                                <dt className="text-muted-foreground">Delivery</dt>
                                <dd className="tabular-nums">{formatPrice(sale.deliveryFee)}</dd>
                              </div>
                            ) : null}
                            <div className="flex justify-between font-medium">
                              <dt>Total</dt>
                              <dd className="tabular-nums">{formatPrice(sale.total)}</dd>
                            </div>
                            <div className="flex justify-between">
                              <dt className="text-muted-foreground">Received</dt>
                              <dd className="tabular-nums">{formatPrice(sale.paid)}</dd>
                            </div>
                          </dl>
                        </div>

                        <div className="space-y-2 text-sm">
                          <p className="text-xs font-medium uppercase text-muted-foreground">
                            Delivery
                          </p>
                          <p>{sale.phone || "no phone"}</p>
                          <p className="text-muted-foreground">
                            {[sale.deliveryMethod, sale.city].filter(Boolean).join(" · ")}
                          </p>
                          {sale.address ? (
                            <p className="text-muted-foreground">
                              <LinkifiedText text={sale.address} />
                            </p>
                          ) : null}
                          {sale.note ? (
                            <p className="italic text-muted-foreground">{sale.note}</p>
                          ) : null}
                          {sale.status === "confirmed" && balanceOwed(sale) > 0 ? (
                            <ReminderButtons
                              target={{
                                name: sale.customerName,
                                phone: sale.phone,
                                owed: balanceOwed(sale),
                                codes: [sale.code],
                              }}
                            />
                          ) : null}
                          {sale.status === "confirmed" ? (
                            <CodBox
                              sale={sale}
                              couriers={couriers}
                              picked={codCourier[sale.id]}
                              onPick={(courierId) =>
                                setCodCourier((current) => ({ ...current, [sale.id]: courierId }))
                              }
                              onWithCourier={markWithCourier}
                              onUndo={undoWithCourier}
                            />
                          ) : null}
                          {sale.status === "confirmed" &&
                          sale.items.some((item) => item.qty > 0) ? (
                            <Button variant="ghost" size="sm" onClick={() => openReturn(sale)}>
                              <RotateCcw className="mr-1 h-4 w-4" />
                              Return items
                            </Button>
                          ) : null}
                          {canFailDelivery(sale) ? (
                            <Button variant="ghost" size="sm" onClick={() => setFailTarget(sale)}>
                              <Truck className="mr-1 h-4 w-4" />
                              Returned by courier
                            </Button>
                          ) : null}
                          {sale.status === "confirmed" ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-red-600 hover:text-red-700"
                              onClick={() => doCancel(sale)}
                            >
                              <Ban className="mr-1 h-4 w-4" />
                              Cancel sale
                            </Button>
                          ) : null}
                          <Button variant="ghost" size="sm" onClick={() => doPrintReceipt(sale)}>
                            <Printer className="mr-1 h-4 w-4" />
                            Receipt
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={returnTarget !== null} onOpenChange={(open) => !open && setReturnTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Return items</DialogTitle>
            <DialogDescription>
              {returnTarget
                ? `${returnTarget.code} — ${returnTarget.customerName}. Returned items go back in stock.`
                : null}
            </DialogDescription>
          </DialogHeader>

          {returnTarget ? (
            <div className="grid gap-3">
              <ul className="space-y-2">
                {returnTarget.items
                  .filter((item) => item.qty > 0)
                  .map((item) => (
                    <li key={item.id} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate">{item.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {[item.size, item.color].filter(Boolean).join(" · ")} ·{" "}
                          {formatPrice(item.unitPrice)} each · bought {item.qty}
                        </span>
                      </span>
                      <Input
                        type="number"
                        min="0"
                        max={item.qty}
                        step="1"
                        className="w-20"
                        aria-label={`Units of ${item.name} returned`}
                        value={returnQty[item.id] ?? 0}
                        onChange={(event) => {
                          const qty = Math.min(
                            Math.max(Math.floor(Number(event.target.value) || 0), 0),
                            item.qty,
                          );
                          setReturnQty((current) => ({ ...current, [item.id]: qty }));
                        }}
                      />
                    </li>
                  ))}
              </ul>

              {returnPreview && returnPreview.returned > 0 ? (
                <dl className="space-y-0.5 rounded-md bg-muted/50 p-3 text-sm">
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Returned value</dt>
                    <dd className="tabular-nums">−{formatPrice(returnPreview.returned)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">New total</dt>
                    <dd className="tabular-nums">{formatPrice(returnPreview.total)}</dd>
                  </div>
                  <div className="flex justify-between font-medium">
                    <dt>Give back to customer</dt>
                    <dd className="tabular-nums">{formatPrice(returnPreview.refund)}</dd>
                  </div>
                  {returnPreview.stillOwed > 0 ? (
                    <div className="flex justify-between text-amber-700">
                      <dt>Customer still owes</dt>
                      <dd className="tabular-nums">{formatPrice(returnPreview.stillOwed)}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}

              {returnPreview && returnPreview.refund > 0 ? (
                <div className="grid gap-1.5">
                  <Label>Refund paid by</Label>
                  <Select value={returnMethod} onValueChange={setReturnMethod}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAYMENT_METHODS.map((method) => (
                        <SelectItem key={method} value={method}>
                          {method}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              <div className="grid gap-1.5">
                <Label htmlFor="return-note">Reason (optional)</Label>
                <Input
                  id="return-note"
                  placeholder="Wrong size, damaged, changed mind…"
                  value={returnNote}
                  onChange={(event) => setReturnNote(event.target.value)}
                />
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setReturnTarget(null)} disabled={saving}>
              Cancel
            </Button>
            <Button
              onClick={submitReturn}
              disabled={saving || !returnPreview || returnPreview.returned <= 0}
            >
              {saving ? "Saving…" : "Save return"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={payTarget !== null} onOpenChange={(open) => !open && setPayTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Take payment</DialogTitle>
            <DialogDescription>
              {payTarget
                ? `${payTarget.code} — ${payTarget.customerName} owes ${formatPrice(balanceOwed(payTarget))}`
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="pay-amount">Amount received</Label>
              <Input
                id="pay-amount"
                type="number"
                step="0.01"
                min="0"
                value={payAmount}
                onChange={(event) => setPayAmount(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>Method</Label>
              <Select value={payMethod} onValueChange={setPayMethod}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAYMENT_METHODS.map((method) => (
                    <SelectItem key={method} value={method}>
                      {method}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setPayTarget(null)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={submitPayment} disabled={saving}>
              {saving ? "Saving…" : "Record payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={cashUpOpen}
        onOpenChange={(open) => {
          setCashUpOpen(open);
          if (!open && typeof window !== "undefined") {
            localStorage.setItem("pos-opening-float", openingFloat);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cash up (end of day)</DialogTitle>
            <DialogDescription>
              Count the drawer and check it against what the system expects.
            </DialogDescription>
          </DialogHeader>

          {cashLoading ? (
            <p className="py-4 text-sm text-muted-foreground">Loading cash movements…</p>
          ) : (
            <div className="grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="cash-date">Date</Label>
                  <Input
                    id="cash-date"
                    type="date"
                    value={cashDate}
                    onChange={(event) => setCashDate(event.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="cash-float">Opening float</Label>
                  <Input
                    id="cash-float"
                    type="number"
                    step="0.01"
                    min="0"
                    value={openingFloat}
                    onChange={(event) => setOpeningFloat(event.target.value)}
                    placeholder="0.00"
                  />
                </div>
              </div>

              <dl className="space-y-1 rounded-md bg-muted/50 p-3 text-sm">
                <div className="flex justify-between">
                  <dt>Sales ({cashUp.salesCount})</dt>
                  <dd className="tabular-nums">{formatPrice(cashUp.billed)}</dd>
                </div>
                {cashUp.byMethod.map(([method, amount]) => (
                  <div key={method} className="flex justify-between">
                    <dt className="text-muted-foreground">{method}</dt>
                    <dd className="tabular-nums">{formatPrice(amount)}</dd>
                  </div>
                ))}
                {cashUp.refunds > 0 ? (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Refunds</dt>
                    <dd className="tabular-nums">−{formatPrice(cashUp.refunds)}</dd>
                  </div>
                ) : null}
              </dl>

              <dl className="space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Cash in</dt>
                  <dd className="tabular-nums">+{formatPrice(cashUp.cashIn)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Cash out</dt>
                  <dd className="tabular-nums">−{formatPrice(cashUp.cashOut)}</dd>
                </div>
                <div className="flex justify-between border-t pt-1 font-medium">
                  <dt>Expected in drawer</dt>
                  <dd className="tabular-nums">{formatPrice(cashUp.expectedCash)}</dd>
                </div>
              </dl>
              {withCouriers > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Not expected in the drawer: {formatPrice(withCouriers)} COD cash still with
                  couriers.{" "}
                  <Link to="/admin/cod" className="text-primary">
                    Record a handover
                  </Link>
                </p>
              ) : null}

              <div className="grid gap-1.5">
                <Label htmlFor="cash-counted">Counted cash</Label>
                <Input
                  id="cash-counted"
                  type="number"
                  step="0.01"
                  min="0"
                  value={countedCash}
                  onChange={(event) => setCountedCash(event.target.value)}
                  placeholder="Count the drawer…"
                />
                {cashDifference !== null ? (
                  <p
                    className={`text-xs ${
                      Math.abs(cashDifference) < 0.005 ? "text-emerald-600" : "text-amber-600"
                    }`}
                  >
                    {Math.abs(cashDifference) < 0.005
                      ? "Drawer is exact ✓"
                      : `${cashDifference > 0 ? "Over" : "Short"} ${formatPrice(Math.abs(cashDifference))}`}
                  </p>
                ) : null}
              </div>

              {!usingLocalOnly ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="cash-note">Note (optional)</Label>
                  <Input
                    id="cash-note"
                    value={cashNote}
                    onChange={(event) => setCashNote(event.target.value)}
                    placeholder="e.g. $5 taken for parking"
                    maxLength={300}
                  />
                  <p className="text-xs text-muted-foreground">
                    {savedCashUp
                      ? `Saved count: ${formatPrice(savedCashUp.countedCash)} (${
                          Math.abs(savedCashUp.difference) < 0.005
                            ? "exact"
                            : `${savedCashUp.difference > 0 ? "over" : "short"} ${formatPrice(Math.abs(savedCashUp.difference))}`
                        }), ${new Date(savedCashUp.updatedAt).toLocaleString()}. Saving again replaces it.`
                      : "Not saved yet. The nightly Telegram summary shows the saved count."}
                  </p>
                </div>
              ) : null}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={printCashUp} disabled={cashLoading}>
              <Printer className="mr-2 h-4 w-4" />
              Print report
            </Button>
            <Button
              variant="outline"
              onClick={sendCashUpToTelegram}
              disabled={cashLoading || sendingReport}
            >
              <Send className="mr-2 h-4 w-4" />
              {sendingReport ? "Sending…" : "Send to Telegram"}
            </Button>
            {!usingLocalOnly ? (
              <Button
                variant="outline"
                onClick={saveCountClick}
                disabled={cashLoading || savingCount || cashUp.counted === null}
              >
                {savingCount ? "Saving…" : "Save count"}
              </Button>
            ) : null}
            {cashDifference !== null && Math.abs(cashDifference) >= 0.005 ? (
              <Button onClick={postDifference} disabled={posting}>
                {posting ? "Saving…" : "Post adjustment"}
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setCashUpOpen(false)}>
                Done
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <FailedDeliveryDialog
        sale={failTarget}
        couriers={couriers}
        onClose={() => setFailTarget(null)}
        onDone={load}
      />
    </AdminShell>
  );
}

/**
 * Cash on delivery for one sale: hand the balance to a courier, see who has
 * it, or undo. Only shown for deliveries (not Pickup) once couriers exist.
 */
function CodBox({
  sale,
  couriers,
  picked,
  onPick,
  onWithCourier,
  onUndo,
}: {
  sale: Sale;
  couriers: Courier[];
  picked: string | undefined;
  onPick: (courierId: string) => void;
  onWithCourier: (sale: Sale, courierId: string | null) => Promise<void>;
  onUndo: (sale: Sale) => Promise<void>;
}) {
  const courierName = couriers.find((c) => c.id === sale.courierId)?.name;

  if (sale.codStatus === "with_courier") {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-sky-200 bg-sky-50 p-2 text-xs text-sky-900">
        <span>
          {formatPrice(courierDue(sale))} with {courierName ?? "the courier"}.{" "}
          <Link to="/admin/cod" className="underline">
            Record the handover
          </Link>
        </span>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void onUndo(sale)}>
          Undo
        </Button>
      </div>
    );
  }
  if (sale.codStatus === "remitted") {
    return (
      <p className="text-xs text-muted-foreground">
        COD cash handed over{courierName ? ` by ${courierName}` : ""}.
      </p>
    );
  }
  if (!couriers.length || sale.deliveryMethod === "Pickup" || balanceOwed(sale) <= 0) return null;

  const active = couriers.filter((c) => !c.archived);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs">
      <span className="text-muted-foreground">Cash on delivery:</span>
      <Select value={picked ?? sale.courierId ?? ""} onValueChange={onPick}>
        <SelectTrigger className="h-7 w-[130px] text-xs">
          <SelectValue placeholder="Courier" />
        </SelectTrigger>
        <SelectContent>
          {active.map((courier) => (
            <SelectItem key={courier.id} value={courier.id}>
              {courier.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        onClick={() => void onWithCourier(sale, picked ?? sale.courierId ?? null)}
      >
        Delivered, courier has the cash
      </Button>
    </div>
  );
}
