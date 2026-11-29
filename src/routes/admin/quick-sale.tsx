import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Banknote, Check, Minus, Plus, Printer, ScanLine, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { TillQueueBar } from "@/components/admin/TillQueueBar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useTillQueue } from "@/hooks/useTillQueue";
import { generateBakongQR, getBakongPaymentConfig, isValidBakongAccount } from "@/lib/bakong";
import { formatPrice } from "@/lib/format";
import { lowStockAfterSale, saleAlertText, sendOwnerAlert } from "@/lib/pos/alerts";
import { loadTillStock, saveTillSale } from "@/lib/pos/offlineQueue";
import { printOrShareSaleReceipt } from "@/lib/pos/receipt";
import { localDate, round2, stockLeft, type Sale, type StockItem } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/quick-sale")({
  head: () => ({ meta: [{ title: "Quick sale - Admin" }] }),
  component: QuickSalePage,
});

interface Line {
  item: StockItem;
  qty: number;
}

/** Walk-in payments offered as one-tap buttons. */
const METHODS = [
  { value: "cash", label: "Cash" },
  { value: "ABA", label: "ABA" },
  { value: "Bakong/KHQR", label: "KHQR" },
] as const;

const NOTES = [5, 10, 20, 50, 100];

function noteSuggestions(total: number): number[] {
  const amounts = new Set<number>();
  for (const step of NOTES) {
    const rounded = Math.ceil(total / step) * step;
    if (rounded > total) amounts.add(rounded);
  }
  return [...amounts].sort((a, b) => a - b).slice(0, 4);
}

const variantLabel = (item: StockItem) =>
  [item.size, item.color].filter((part) => part && part !== "One size").join(" · ");

/**
 * Walk-in till for scanning: scan (or type) a SKU, Enter, repeat; pick how
 * the customer paid; done. Paid in full, no delivery, no customer details.
 * Bookings, deposits and deliveries use "New sale".
 */
function QuickSalePage() {
  const [stock, setStock] = useState<StockItem[]>([]);
  const [stockCachedAt, setStockCachedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [code, setCode] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [method, setMethod] = useState<(typeof METHODS)[number]["value"]>("cash");
  const [given, setGiven] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{
    sale: Sale;
    change: number;
    given: number;
    queued: boolean;
  } | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);

  const reloadStock = async () => {
    try {
      const { items, cachedAt } = await loadTillStock();
      setStock(items);
      setStockCachedAt(cachedAt);
      return items;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load stock");
      return stock;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reloadStock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const till = useTillQueue(() => void reloadStock());

  const focusScan = () => window.setTimeout(() => scanRef.current?.focus(), 0);

  const total = round2(lines.reduce((sum, line) => sum + line.qty * line.item.price, 0));
  const units = lines.reduce((sum, line) => sum + line.qty, 0);
  const givenValue = Number.parseFloat(given);
  const change =
    method === "cash" && Number.isFinite(givenValue) && givenValue > total
      ? round2(givenValue - total)
      : 0;
  const short = method === "cash" && Number.isFinite(givenValue) && givenValue < total;

  const matches = useMemo(() => {
    const term = code.trim().toLowerCase();
    if (term.length < 2) return [];
    return stock
      .filter((item) => stockLeft(item) > 0)
      .filter((item) =>
        [item.sku, item.name, item.size, item.color].join(" ").toLowerCase().includes(term),
      )
      .slice(0, 8);
  }, [stock, code]);

  const add = (item: StockItem) => {
    const inCart = lines.find((line) => line.item.id === item.id)?.qty ?? 0;
    if (inCart >= stockLeft(item)) {
      toast.error(`Only ${stockLeft(item)} left of ${item.name} ${variantLabel(item)}`);
      return;
    }
    setDone(null);
    setLines((current) =>
      inCart
        ? current.map((line) => (line.item.id === item.id ? { ...line, qty: line.qty + 1 } : line))
        : [...current, { item, qty: 1 }],
    );
    setCode("");
    focusScan();
  };

  const onScan = () => {
    const term = code.trim().toLowerCase();
    if (!term) return;
    const exact = stock.find((item) => item.sku.toLowerCase() === term);
    if (exact) {
      if (stockLeft(exact) <= 0) {
        toast.error(`${exact.name} ${variantLabel(exact)} is sold out`);
        setCode("");
      } else add(exact);
      return;
    }
    if (matches.length === 1) return add(matches[0]);
    if (matches.length === 0) toast.error(`No item in stock with code “${code.trim()}”`);
  };

  const changeQty = (id: string, delta: number) => {
    setLines((current) =>
      current.flatMap((line) => {
        if (line.item.id !== id) return [line];
        const qty = line.qty + delta;
        if (qty <= 0) return [];
        if (qty > stockLeft(line.item)) {
          toast.error(`Only ${stockLeft(line.item)} left`);
          return [line];
        }
        return [{ ...line, qty }];
      }),
    );
    focusScan();
  };

  const bakong = getBakongPaymentConfig();
  const khqr = useMemo(() => {
    if (method !== "Bakong/KHQR" || total <= 0 || !isValidBakongAccount(bakong.merchantAccount))
      return null;
    return generateBakongQR(bakong, {
      amount: total,
      currency: "USD",
      storeLabel: "BillieGrace POS",
      expiresInMinutes: 10,
    });
    // Regenerate only when the amount or method changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, total]);

  const complete = async () => {
    if (!lines.length) return toast.error("Scan an item first");
    if (short) return toast.error("The cash given is less than the total");
    setSaving(true);
    try {
      const { sale, queued } = await saveTillSale({
        soldAt: localDate(),
        customerName: "",
        phone: "",
        address: "",
        city: "",
        channel: "walk-in",
        deliveryMethod: "Pickup",
        deliveryFee: 0,
        deliveryStatus: "delivered",
        discount: 0,
        paid: total,
        paymentMethod: method,
        note: "Quick sale",
        items: lines.map(({ item, qty }) => ({
          stockItemId: item.id,
          name: item.name,
          size: item.size,
          color: item.color,
          qty,
          unitPrice: item.price,
          unitCost: item.cost,
        })),
      });
      setDone({ sale, change, given: change > 0 ? givenValue : 0, queued });
      setLines([]);
      setGiven("");
      setMethod("cash");
      const fresh = await reloadStock();
      if (!queued) void sendOwnerAlert(saleAlertText(sale, lowStockAfterSale(sale, fresh)));
      toast.success(queued ? `${sale.code} saved on this device` : `${sale.code} saved`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the sale");
    } finally {
      setSaving(false);
      focusScan();
    }
  };

  const printReceipt = async () => {
    if (!done) return;
    try {
      await printOrShareSaleReceipt(done.sale, { cashGiven: done.given });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not print the receipt");
    }
  };

  return (
    <AdminShell
      title="Quick sale"
      description="Scan, take the money, next customer."
      actions={
        <Button variant="outline" size="sm" asChild>
          <Link to="/admin/pos">Full sale form</Link>
        </Button>
      }
    >
      <div className="mx-auto max-w-3xl space-y-4">
        <TillQueueBar till={till} stockCachedAt={stockCachedAt} />

        <div className="relative">
          <ScanLine className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={scanRef}
            className="h-14 pl-11 text-lg"
            placeholder={loading ? "Loading stock…" : "Scan or type a SKU, then Enter"}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onScan();
              }
            }}
            disabled={loading}
            autoFocus
            autoComplete="off"
            inputMode="search"
          />
          {matches.length > 0 ? (
            <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-md border bg-popover shadow-md">
              {matches.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted"
                    onClick={() => add(item)}
                  >
                    <span className="min-w-0">
                      <span className="font-medium">{item.name}</span>
                      <span className="text-muted-foreground">
                        {variantLabel(item) ? ` · ${variantLabel(item)}` : ""} · {item.sku}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {formatPrice(item.price)} · {stockLeft(item)} left
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {done && lines.length === 0 ? (
          <Card className="border-emerald-200 bg-emerald-50">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-medium text-emerald-900">
                  <Check className="mr-1 inline h-4 w-4" />
                  {done.sale.code} · {formatPrice(done.sale.total)} by {done.sale.paymentMethod}
                  {done.queued ? " · saved on this device" : ""}
                </p>
                {done.change > 0 ? (
                  <p className="text-2xl font-bold tabular-nums text-emerald-900">
                    Change {formatPrice(done.change)}
                  </p>
                ) : null}
              </div>
              <Button variant="outline" onClick={() => void printReceipt()}>
                <Printer className="mr-2 h-4 w-4" />
                Receipt
              </Button>
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardContent className="space-y-3 p-4">
            {lines.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Scan an item to start. A USB or Bluetooth barcode scanner types the SKU and presses
                Enter for you.
              </p>
            ) : (
              <ul className="divide-y">
                {lines.map(({ item, qty }) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{item.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {[item.sku, variantLabel(item)].filter(Boolean).join(" · ")} ·{" "}
                        {formatPrice(item.price)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-9 w-9"
                        onClick={() => changeQty(item.id, -1)}
                      >
                        {qty === 1 ? <Trash2 className="h-4 w-4" /> : <Minus className="h-4 w-4" />}
                        <span className="sr-only">Less</span>
                      </Button>
                      <span className="w-8 text-center tabular-nums">{qty}</span>
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-9 w-9"
                        onClick={() => changeQty(item.id, 1)}
                      >
                        <Plus className="h-4 w-4" />
                        <span className="sr-only">More</span>
                      </Button>
                      <span className="w-20 text-right font-medium tabular-nums">
                        {formatPrice(qty * item.price)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-baseline justify-between border-t pt-3">
              <span className="text-muted-foreground">
                {units} item{units === 1 ? "" : "s"}
              </span>
              <span className="text-3xl font-bold tabular-nums">{formatPrice(total)}</span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {METHODS.map((option) => (
                <Button
                  key={option.value}
                  variant={method === option.value ? "default" : "outline"}
                  className="h-12"
                  onClick={() => {
                    setMethod(option.value);
                    focusScan();
                  }}
                >
                  {option.value === "cash" ? <Banknote className="mr-2 h-4 w-4" /> : null}
                  {option.label}
                </Button>
              ))}
            </div>

            {method === "cash" && total > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Customer gave:</span>
                {noteSuggestions(total).map((amount) => (
                  <Button
                    key={amount}
                    size="sm"
                    variant={givenValue === amount ? "default" : "secondary"}
                    onClick={() => setGiven(String(amount))}
                  >
                    {formatPrice(amount)}
                  </Button>
                ))}
                <Input
                  className="h-9 w-28"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Other"
                  value={given}
                  onChange={(event) => setGiven(event.target.value)}
                  aria-label="Cash given"
                />
                {change > 0 ? (
                  <span className="ml-auto text-lg font-semibold tabular-nums text-emerald-700">
                    Change {formatPrice(change)}
                  </span>
                ) : null}
                {short ? (
                  <span className="ml-auto text-sm text-red-700">Not enough cash</span>
                ) : null}
              </div>
            ) : null}

            {method === "Bakong/KHQR" && total > 0 ? (
              khqr ? (
                <div className="flex flex-col items-center gap-2">
                  <div className="rounded-xl border-4 border-red-600 bg-white p-3">
                    <QRCodeSVG value={khqr} size={200} level="M" marginSize={0} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Customer scans with any bank app. Check the payment arrived, then complete.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-amber-800">
                  Set VITE_BAKONG_MERCHANT_ACCOUNT to show a KHQR here.
                </p>
              )
            ) : null}

            <Button
              size="lg"
              className="h-14 w-full text-lg"
              onClick={() => void complete()}
              disabled={saving || lines.length === 0 || short}
            >
              {saving ? "Saving…" : `Complete · ${formatPrice(total)}`}
            </Button>
          </CardContent>
        </Card>
      </div>
    </AdminShell>
  );
}
