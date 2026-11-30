import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Copy, Download, PackagePlus, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { reorderSuggestions, supplierOrderText, type ReorderLine } from "@/lib/pos/reorder";
import { downloadFile, listStockItems, toCsv } from "@/lib/pos/store";
import {
  DEFAULT_LEAD_TIME_DAYS,
  groupByProduct,
  listSuppliers,
  setItemsSupplier,
  supplierTelegramLink,
  unitsSoldSince,
  type Supplier,
} from "@/lib/pos/suppliers";
import { localDate, round2, type StockItem } from "@/lib/pos/types";
import { loadShopSettings, saveShopSettings } from "@/lib/shopSettings";

export const Route = createFileRoute("/admin/reorder")({
  head: () => ({ meta: [{ title: "Reorder - Admin" }] }),
  component: ReorderPage,
});

const PERIODS = [30, 60, 90] as const;
const NO_SUPPLIER = "__none";

const REASON: Record<ReorderLine["reason"], { label: string; className: string }> = {
  sold_out: { label: "sold out", className: "border-red-200 text-red-700" },
  low: { label: "low", className: "border-amber-200 text-amber-700" },
  runs_out: { label: "runs out soon", className: "border-sky-200 text-sky-700" },
};

function variantLabel(item: StockItem): string {
  return [item.size === "Default" || item.size === "One size" ? "" : item.size, item.color]
    .filter(Boolean)
    .join(" · ");
}

function ReorderPage() {
  const [items, setItems] = useState<StockItem[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [sold, setSold] = useState<Map<string, number>>(new Map());
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<number>(PERIODS[0]);
  const [coverDays, setCoverDays] = useState("");
  const [savedCover, setSavedCover] = useState(14);
  const [quantities, setQuantities] = useState<Record<string, string>>({});

  const load = async (days: number) => {
    setLoading(true);
    try {
      const since = new Date();
      since.setDate(since.getDate() - days);
      const [nextItems, nextSuppliers, nextSold, settings] = await Promise.all([
        listStockItems(false),
        listSuppliers(true),
        unitsSoldSince(localDate(since)),
        loadShopSettings(),
      ]);
      setItems(nextItems);
      setSuppliers(nextSuppliers);
      setSold(nextSold);
      setSavedCover(settings.reorderCoverDays);
      // Use the saved default until someone types a different number.
      setCoverDays((current) => current || String(settings.reorderCoverDays));
      setQuantities({});
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load the reorder list");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(PERIODS[0]);
  }, []);

  const supplierById = useMemo(() => new Map(suppliers.map((s) => [s.id, s])), [suppliers]);
  const cover = Math.max(Math.round(Number(coverDays) || savedCover), 1);

  const lines = useMemo(
    () =>
      reorderSuggestions(items, sold, {
        periodDays: period,
        coverDays: cover,
        leadTimeDays: (item) => {
          const supplier = item.supplierId ? supplierById.get(item.supplierId) : undefined;
          return supplier ? supplier.leadTimeDays : DEFAULT_LEAD_TIME_DAYS;
        },
      }),
    [items, sold, period, cover, supplierById],
  );

  const qtyFor = (line: ReorderLine) => {
    const typed = quantities[line.item.id];
    if (typed === undefined) return line.suggested;
    const value = Math.round(Number(typed));
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  const groups = useMemo(() => {
    const map = new Map<string, ReorderLine[]>();
    for (const line of lines) {
      const key =
        line.item.supplierId && supplierById.has(line.item.supplierId)
          ? line.item.supplierId
          : NO_SUPPLIER;
      map.set(key, [...(map.get(key) ?? []), line]);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === NO_SUPPLIER
        ? 1
        : b === NO_SUPPLIER
          ? -1
          : (supplierById.get(a)?.name ?? "").localeCompare(supplierById.get(b)?.name ?? ""),
    );
  }, [lines, supplierById]);

  const totals = {
    rows: lines.length,
    units: lines.reduce((sum, line) => sum + qtyFor(line), 0),
    cost: round2(lines.reduce((sum, line) => sum + qtyFor(line) * line.item.cost, 0)),
    soldOut: lines.filter((line) => line.left <= 0).length,
  };

  const saveCover = async () => {
    try {
      const settings = await saveShopSettings({ reorderCoverDays: cover });
      setSavedCover(settings.reorderCoverDays);
      toast.success(`Reorders now cover ${settings.reorderCoverDays} days of sales`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    }
  };

  const changePeriod = (value: string) => {
    const days = Number(value);
    setPeriod(days);
    void load(days);
  };

  const orderText = (supplierKey: string, groupLines: ReorderLine[]) =>
    supplierOrderText(
      supplierById.get(supplierKey)?.name ?? "",
      groupLines.map((line) => ({ item: line.item, qty: qtyFor(line) })),
    );

  const copyOrder = async (supplierKey: string, groupLines: ReorderLine[]) => {
    try {
      await navigator.clipboard.writeText(orderText(supplierKey, groupLines));
      toast.success("Order copied");
    } catch {
      toast.error("Could not copy. Select the text by hand.");
    }
  };

  const sendOrder = async (supplier: Supplier, groupLines: ReorderLine[]) => {
    const link = supplierTelegramLink(supplier);
    if (!link) return toast.error("Add a phone or Telegram username to this supplier first");
    await copyOrder(supplier.id, groupLines);
    toast.message("Paste the order in the Telegram chat");
    window.open(link, "_blank", "noopener");
  };

  const assignSupplier = async (item: StockItem, supplierId: string) => {
    // Every size/colour of the product moves together.
    const group = groupByProduct(items).find((g) => g.rows.some((row) => row.id === item.id));
    const ids = group ? group.rows.map((row) => row.id) : [item.id];
    try {
      await setItemsSupplier(ids, supplierId);
      setItems((current) =>
        current.map((row) => (ids.includes(row.id) ? { ...row, supplierId } : row)),
      );
      toast.success(`${item.name} → ${supplierById.get(supplierId)?.name ?? "supplier"}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not set the supplier");
    }
  };

  const exportCsv = () =>
    downloadFile(
      `reorder-${localDate()}.csv`,
      toCsv(
        lines.map((line) => ({
          Supplier: supplierById.get(line.item.supplierId ?? "")?.name ?? "",
          SKU: line.item.sku,
          Item: line.item.name,
          Size: line.item.size,
          Color: line.item.color,
          Left: line.left,
          [`Sold (${period} days)`]: line.soldInPeriod,
          "Days left": line.daysLeft ?? "",
          "Lead time": line.leadTimeDays,
          Order: qtyFor(line),
          "Unit cost": line.item.cost,
          "Order cost": round2(qtyFor(line) * line.item.cost),
        })),
      ),
      "text/csv",
    );

  const activeSuppliers = suppliers.filter((s) => !s.archived);

  return (
    <AdminShell
      title="Reorder"
      description="What to buy next, worked out from recent sales and each supplier's lead time."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={lines.length === 0}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => void load(period)} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          label="To reorder"
          value={String(totals.rows)}
          hint={`${totals.soldOut} sold out`}
          icon={PackagePlus}
          tone={totals.rows > 0 ? "warn" : "default"}
        />
        <StatCard label="Units" value={String(totals.units)} hint="With the quantities below" />
        <StatCard
          label="Estimated cost"
          value={formatPrice(totals.cost)}
          hint="At current unit cost"
        />
      </div>

      <Card className="mt-6">
        <CardContent className="flex flex-wrap items-end gap-4 pt-6 text-sm">
          <div className="grid gap-1.5">
            <Label>Sales pace from the last</Label>
            <Select value={String(period)} onValueChange={changePeriod}>
              <SelectTrigger className="w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PERIODS.map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    {days} days
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cover-days">Buy enough for (days)</Label>
            <div className="flex gap-2">
              <Input
                id="cover-days"
                type="number"
                min={1}
                max={365}
                className="w-[100px]"
                value={coverDays}
                onChange={(event) => setCoverDays(event.target.value)}
              />
              {cover !== savedCover ? (
                <Button variant="outline" onClick={() => void saveCover()}>
                  Save as default
                </Button>
              ) : null}
            </div>
          </div>
          <p className="min-w-[220px] flex-1 text-xs text-muted-foreground">
            Order = sales per day × (lead time + {cover} days) − what is left, and always above the
            low-stock alert. Change a quantity before copying the order.
          </p>
        </CardContent>
      </Card>

      {loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Working out the list…</p>
      ) : lines.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          Nothing to reorder. Every item is above its alert level and will last the lead time.
        </p>
      ) : (
        <div className="mt-6 space-y-4">
          {groups.map(([key, groupLines]) => {
            const supplier = supplierById.get(key);
            const groupCost = round2(
              groupLines.reduce((sum, line) => sum + qtyFor(line) * line.item.cost, 0),
            );
            return (
              <Card key={key}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-3">
                  <div>
                    <CardTitle className="text-base">{supplier?.name ?? "No supplier"}</CardTitle>
                    <CardDescription>
                      {supplier
                        ? `${supplier.leadTimeDays}-day lead time · ${groupLines.length} item${groupLines.length === 1 ? "" : "s"} · ${formatPrice(groupCost)}`
                        : `Uses a ${DEFAULT_LEAD_TIME_DAYS}-day lead time. Pick a supplier for each item, or set them on the Suppliers page.`}
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void copyOrder(key, groupLines)}
                    >
                      <Copy className="mr-2 h-4 w-4" />
                      Copy order
                    </Button>
                    {supplier ? (
                      <Button size="sm" onClick={() => void sendOrder(supplier, groupLines)}>
                        <Send className="mr-2 h-4 w-4" />
                        Telegram
                      </Button>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent>
                  <ul className="divide-y">
                    {groupLines.map((line) => (
                      <li
                        key={line.item.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{line.item.name}</span>
                            <span className="text-muted-foreground">{variantLabel(line.item)}</span>
                            <Badge variant="outline" className={REASON[line.reason].className}>
                              {REASON[line.reason].label}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            <span className="font-mono">{line.item.sku}</span> · {line.left} left ·{" "}
                            {line.soldInPeriod} sold in {period} days
                            {line.daysLeft !== null ? ` · about ${line.daysLeft} days left` : ""}
                          </p>
                        </div>
                        {!supplier && activeSuppliers.length ? (
                          <Select onValueChange={(value) => void assignSupplier(line.item, value)}>
                            <SelectTrigger className="h-8 w-[150px] text-xs">
                              <SelectValue placeholder="Pick supplier" />
                            </SelectTrigger>
                            <SelectContent>
                              {activeSuppliers.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : null}
                        <div className="flex items-center gap-2">
                          <Label
                            htmlFor={`qty-${line.item.id}`}
                            className="text-xs text-muted-foreground"
                          >
                            Order
                          </Label>
                          <Input
                            id={`qty-${line.item.id}`}
                            type="number"
                            min={0}
                            className="h-8 w-[80px] text-right"
                            value={quantities[line.item.id] ?? String(line.suggested)}
                            onChange={(event) =>
                              setQuantities((current) => ({
                                ...current,
                                [line.item.id]: event.target.value,
                              }))
                            }
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
          <p className="text-xs text-muted-foreground">
            When the goods arrive, record them on the{" "}
            <Link to="/admin/inventory" className="text-primary">
              Stock page
            </Link>{" "}
            with Restock and pick the supplier.
          </p>
        </div>
      )}
    </AdminShell>
  );
}
