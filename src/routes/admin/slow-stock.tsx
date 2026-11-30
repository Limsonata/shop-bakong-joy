import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Download, Hourglass, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatPrice } from "@/lib/format";
import {
  BUCKET_LABEL,
  loadStockAging,
  sizeSummary,
  slowStock,
  type AgeBucket,
  type AgingRow,
} from "@/lib/pos/aging";
import { downloadFile, listStockItems, toCsv } from "@/lib/pos/store";
import { localDate, round2, stockLabel, type StockItem } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/slow-stock")({
  head: () => ({ meta: [{ title: "Slow stock - Admin" }] }),
  component: SlowStockPage,
});

type Filter = "slow" | AgeBucket | "all";

const BUCKET_TONE: Record<AgeBucket, string> = {
  "90": "border-red-200 text-red-700",
  "60": "border-amber-200 text-amber-700",
  "30": "border-yellow-200 text-yellow-700",
  moving: "border-emerald-200 text-emerald-700",
};

const percent = (value: number) => `${Math.round(value * 100)}%`;

function SlowStockPage() {
  const [items, setItems] = useState<StockItem[]>([]);
  const [aging, setAging] = useState<Map<string, AgingRow>>(new Map());
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("slow");

  const load = async () => {
    setLoading(true);
    try {
      const [nextItems, nextAging] = await Promise.all([listStockItems(false), loadStockAging()]);
      setItems(nextItems);
      setAging(nextAging);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load the report");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const lines = useMemo(() => slowStock(items, aging), [items, aging]);
  const sizes = useMemo(() => sizeSummary(items, aging), [items, aging]);

  const totals = useMemo(() => {
    const sum = (bucket: AgeBucket) => {
      const rows = lines.filter((line) => line.bucket === bucket);
      return { count: rows.length, value: round2(rows.reduce((s, l) => s + l.value, 0)) };
    };
    return { b90: sum("90"), b60: sum("60"), b30: sum("30") };
  }, [lines]);

  const visible = lines.filter((line) =>
    filter === "all" ? true : filter === "slow" ? line.bucket !== "moving" : line.bucket === filter,
  );

  const exportCsv = () =>
    downloadFile(
      `slow-stock-${localDate()}.csv`,
      toCsv(
        visible.map((line) => ({
          SKU: line.item.sku,
          Item: line.item.name,
          Size: line.item.size,
          Color: line.item.color,
          Category: line.item.category,
          Left: line.left,
          "Value at cost": line.value,
          Price: line.item.price,
          "Last sold": line.lastSold ?? "never",
          "Days idle": line.idleDays,
          "Sold 90 days": line.sold90,
          "Sell-through 90 days": percent(line.sellThrough),
          Group: BUCKET_LABEL[line.bucket],
        })),
      ),
      "text/csv",
    );

  return (
    <AdminShell
      title="Slow stock"
      description="Stock that isn't selling, how long it has waited and the money tied up in it."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={visible.length === 0}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          label="90+ days"
          value={formatPrice(totals.b90.value)}
          hint={`${totals.b90.count} item${totals.b90.count === 1 ? "" : "s"} at cost`}
          icon={Hourglass}
          tone={totals.b90.count ? "bad" : "default"}
        />
        <StatCard
          label="60–89 days"
          value={formatPrice(totals.b60.value)}
          hint={`${totals.b60.count} item${totals.b60.count === 1 ? "" : "s"} at cost`}
          tone={totals.b60.count ? "warn" : "default"}
        />
        <StatCard
          label="30–59 days"
          value={formatPrice(totals.b30.value)}
          hint={`${totals.b30.count} item${totals.b30.count === 1 ? "" : "s"} at cost`}
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="text-base">Items</CardTitle>
              <CardDescription>
                Days since the last sale (or since it arrived, if it never sold). Consider a
                discount, a set, or moving it to the front.
              </CardDescription>
            </div>
            <Select value={filter} onValueChange={(value) => setFilter(value as Filter)}>
              <SelectTrigger className="w-[210px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="slow">Not sold in 30+ days</SelectItem>
                <SelectItem value="90">{BUCKET_LABEL["90"]}</SelectItem>
                <SelectItem value="60">{BUCKET_LABEL["60"]}</SelectItem>
                <SelectItem value="30">{BUCKET_LABEL["30"]}</SelectItem>
                <SelectItem value="all">Everything in stock</SelectItem>
              </SelectContent>
            </Select>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
            ) : visible.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                Nothing here. Everything in stock sold in the last 30 days.
              </p>
            ) : (
              <ul className="divide-y text-sm">
                {visible.map((line) => (
                  <li
                    key={line.item.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {line.item.productId ? (
                          <Link
                            to="/admin/products/$id"
                            params={{ id: line.item.productId }}
                            className="font-medium hover:underline"
                            title="Change the price on the Products page"
                          >
                            {stockLabel(line.item)}
                          </Link>
                        ) : (
                          <span className="font-medium">{stockLabel(line.item)}</span>
                        )}
                        <Badge variant="outline" className={BUCKET_TONE[line.bucket]}>
                          {line.neverSold
                            ? `never sold · ${line.idleDays} d`
                            : `${line.idleDays} d`}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        <span className="font-mono">{line.item.sku}</span> · last sold{" "}
                        {line.lastSold ?? "never"} · {line.sold90} sold in 90 days ·{" "}
                        {percent(line.sellThrough)} sell-through
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold tabular-nums">{line.left} left</p>
                      <p className="text-xs text-muted-foreground">
                        {formatPrice(line.value)} cost · {formatPrice(line.item.price)} each
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">By size (90 days)</CardTitle>
            <CardDescription>
              Sell-through = sold ÷ (sold + left). Low numbers are sizes to buy less of.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {sizes.length === 0 ? (
              <p className="text-sm text-muted-foreground">No stock yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {sizes.map((size) => (
                  <li key={size.size}>
                    <div className="flex justify-between">
                      <span>{size.size}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {size.sold90} sold · {size.left} left · {percent(size.sellThrough)}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 rounded bg-muted">
                      <div
                        className="h-1.5 rounded bg-primary"
                        style={{ width: percent(size.sellThrough) }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </AdminShell>
  );
}
