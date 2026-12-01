import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  DollarSign,
  Download,
  PackageMinus,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tag,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { LabelDialog } from "@/components/admin/LabelDialog";
import { StatCard } from "@/components/admin/StatCard";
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
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatPrice } from "@/lib/format";
import {
  adjustStock,
  downloadFile,
  listStockItems,
  recordStockReceipt,
  restockItem,
  toCsv,
  updateStockItem,
} from "@/lib/pos/store";
import type { LabelRequest } from "@/lib/pos/labels";
import {
  NEW_PRODUCT,
  buildReceiptLines,
  groupStockItems,
  newProduct,
  newVariant,
  previewLines,
  productFromGroup,
  type FormProduct,
  type FormVariant,
} from "@/lib/pos/receiptForm";
import { allocateDelivery, type DeliveryAllocation } from "@/lib/pos/stockReceipt";
import { listSuppliers, type Supplier } from "@/lib/pos/suppliers";
import { isLowStock, round2, stockLeft, type StockItem } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/inventory")({
  head: () => ({ meta: [{ title: "Stock - Admin" }] }),
  component: InventoryPage,
});

/**
 * The Stock page only logs quantity changes. Products (name, price, cost,
 * variants) are defined once on the Products page — this page never re-types
 * them.
 */

/** Small per-item form used by Edit: only stock-hygiene fields. */
interface ItemFormState {
  lowStockAt: string;
  note: string;
}

function toForm(item: StockItem): ItemFormState {
  return { lowStockAt: String(item.lowStockAt), note: item.note };
}

/** Damaged and lost remove units; a stock count sets the number on the shelf (up or down). */
type WriteOffReason = "damaged" | "lost" | "recount";

/** Restock supplier picker: a supplier id, "" (none) or OTHER_SUPPLIER (type a name). */
const OTHER_SUPPLIER = "__other";
const NO_SUPPLIER = "__none";

const WRITE_OFF_LABEL: Record<WriteOffReason, string> = {
  damaged: "Damaged",
  lost: "Lost / stolen",
  recount: "Stock count (set the real number)",
};

function InventoryPage() {
  const [items, setItems] = useState<StockItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [onlyLowStock, setOnlyLowStock] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const [editing, setEditing] = useState<StockItem | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ItemFormState>({ lowStockAt: "0", note: "" });
  const [saving, setSaving] = useState(false);

  const [restockTarget, setRestockTarget] = useState<StockItem | null>(null);
  const [restockQty, setRestockQty] = useState("1");
  const [restockCost, setRestockCost] = useState("");
  const [restockDelivery, setRestockDelivery] = useState("");
  const [restockSupplier, setRestockSupplier] = useState("");
  const [restockSupplierId, setRestockSupplierId] = useState(NO_SUPPLIER);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [restockPostExpense, setRestockPostExpense] = useState(true);
  const [restockLabels, setRestockLabels] = useState(false);

  // New stock batch: several different items from one supplier shipment,
  // with a single delivery fee for the whole box.
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchDelivery, setBatchDelivery] = useState("");
  const [batchAllocation, setBatchAllocation] = useState<DeliveryAllocation>("value");
  const [batchSupplierId, setBatchSupplierId] = useState(NO_SUPPLIER);
  const [batchSupplier, setBatchSupplier] = useState("");
  const [batchPostExpense, setBatchPostExpense] = useState(true);
  const [batchProducts, setBatchProducts] = useState<FormProduct[]>([newProduct()]);
  const stockGroups = useMemo(() => groupStockItems(items), [items]);

  // Price labels: which items and how many of each.
  const [labelRequests, setLabelRequests] = useState<LabelRequest[]>([]);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const openLabels = (requests: LabelRequest[]) => {
    setLabelRequests(requests);
    setLabelsOpen(true);
  };

  const [writeOffTarget, setWriteOffTarget] = useState<StockItem | null>(null);
  const [writeOffQty, setWriteOffQty] = useState("1");
  const [writeOffReason, setWriteOffReason] = useState<WriteOffReason>("damaged");
  const [writeOffNote, setWriteOffNote] = useState("");

  const load = async () => {
    setIsLoading(true);
    try {
      setItems(await listStockItems(true));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load stock");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // Suppliers are optional: before the migration runs, restock takes a typed name.
    listSuppliers()
      .then(setSuppliers)
      .catch(() => setSuppliers([]));
  }, []);

  const categories = useMemo(
    () => Array.from(new Set(items.map((item) => item.category))).sort(),
    [items],
  );

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((item) => {
      if (!showArchived && item.archived) return false;
      if (categoryFilter !== "all" && item.category !== categoryFilter) return false;
      if (onlyLowStock && !isLowStock(item)) return false;
      if (!term) return true;
      return [item.sku, item.name, item.size, item.color, item.category]
        .join(" ")
        .toLowerCase()
        .includes(term);
    });
  }, [items, search, categoryFilter, onlyLowStock, showArchived]);

  const totals = useMemo(() => {
    const active = items.filter((item) => !item.archived);
    return {
      skus: active.length,
      units: active.reduce((sum, item) => sum + Math.max(stockLeft(item), 0), 0),
      value: round2(
        active.reduce((sum, item) => sum + Math.max(stockLeft(item), 0) * item.cost, 0),
      ),
      potential: round2(
        active.reduce((sum, item) => sum + Math.max(stockLeft(item), 0) * item.price, 0),
      ),
      low: active.filter(isLowStock).length,
    };
  }, [items]);

  const openEdit = (item: StockItem) => {
    setEditing(item);
    setForm(toForm(item));
    setFormOpen(true);
  };

  const submitForm = async () => {
    if (!editing) return;
    const lowStockAt = Math.max(Number(form.lowStockAt) || 0, 0);

    setSaving(true);
    try {
      await updateStockItem(editing.id, { lowStockAt, note: form.note });
      toast.success(`${editing.sku} updated`);
      setFormOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the item");
    } finally {
      setSaving(false);
    }
  };

  const openWriteOff = (item: StockItem) => {
    setWriteOffTarget(item);
    setWriteOffQty("1");
    setWriteOffReason("damaged");
    setWriteOffNote("");
  };

  const submitWriteOff = async () => {
    if (!writeOffTarget) return;
    const quantity = Number(writeOffQty);
    const left = stockLeft(writeOffTarget);
    const recount = writeOffReason === "recount";
    if (!Number.isInteger(quantity) || quantity < (recount ? 0 : 1)) {
      return toast.error(recount ? "Enter how many you counted" : "Enter a whole quantity");
    }
    if (!recount && quantity > left) {
      return toast.error(`Only ${left} left — cannot write off ${quantity}`);
    }
    const delta = recount ? quantity - left : -quantity;
    if (delta === 0) {
      toast.success(`Count matches: ${left} on the shelf`);
      setWriteOffTarget(null);
      return;
    }
    const extra = writeOffNote.trim();
    const note = recount
      ? `Stock count: counted ${quantity}, system had ${left}${extra ? ` — ${extra}` : ""}`
      : `${writeOffReason === "damaged" ? "Damaged" : "Lost"}${extra ? ` — ${extra}` : ""}`;

    setSaving(true);
    try {
      const updated = await adjustStock({
        stockItemId: writeOffTarget.id,
        delta,
        reason: recount ? "adjustment" : "loss",
        note,
      });
      toast.success(
        recount
          ? `${updated.name}: stock set to ${quantity} (${delta > 0 ? "+" : ""}${delta})`
          : `Wrote off ${quantity} × ${updated.name}`,
      );
      setWriteOffTarget(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the write-off");
    } finally {
      setSaving(false);
    }
  };

  const openRestock = (item: StockItem) => {
    setRestockTarget(item);
    setRestockQty("1");
    setRestockCost(String(item.cost));
    setRestockDelivery("");
    setRestockSupplier("");
    setRestockSupplierId(
      item.supplierId && suppliers.some((s) => s.id === item.supplierId)
        ? item.supplierId
        : suppliers.length
          ? NO_SUPPLIER
          : OTHER_SUPPLIER,
    );
    setRestockPostExpense(true);
    setRestockLabels(false);
  };

  const submitRestock = async () => {
    if (!restockTarget) return;
    const quantity = Number(restockQty);
    const itemCost = Number(restockCost);
    const deliveryFee = restockDelivery.trim() === "" ? 0 : Number(restockDelivery);
    if (!Number.isInteger(quantity) || quantity <= 0) return toast.error("Enter a whole quantity");
    if (!Number.isFinite(itemCost) || itemCost < 0) return toast.error("Enter a valid unit cost");
    if (!Number.isFinite(deliveryFee) || deliveryFee < 0) {
      return toast.error("Enter a valid delivery fee");
    }
    // Landed cost: spread the shipment's delivery fee across every unit received.
    // Kept unrounded so the cash book total equals goods + delivery exactly.
    const unitCost = itemCost + deliveryFee / quantity;

    setSaving(true);
    try {
      await restockItem({
        stockItemId: restockTarget.id,
        quantity,
        unitCost,
        supplier:
          restockSupplierId === OTHER_SUPPLIER ? restockSupplier.trim() || undefined : undefined,
        supplierId:
          restockSupplierId !== OTHER_SUPPLIER && restockSupplierId !== NO_SUPPLIER
            ? restockSupplierId
            : null,
        postExpense: restockPostExpense,
      });
      toast.success(
        restockPostExpense
          ? `Added ${quantity} × ${restockTarget.name} and recorded ${formatPrice(round2(unitCost * quantity))} expense`
          : `Added ${quantity} × ${restockTarget.name}`,
      );
      const restocked = restockTarget;
      setRestockTarget(null);
      if (restockLabels) openLabels([{ item: restocked, copies: quantity }]);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the restock");
    } finally {
      setSaving(false);
    }
  };

  const updateBatchProduct = (key: string, patch: Partial<FormProduct>) => {
    setBatchProducts((prev) => prev.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  };

  const pickBatchProduct = (key: string, value: string) => {
    setBatchProducts((prev) =>
      prev.map((p) => {
        if (p.key !== key) return p;
        const group = stockGroups.find((candidate) => candidate.key === value);
        return group ? productFromGroup(group, key) : { ...newProduct(), key };
      }),
    );
  };

  const updateBatchVariant = (
    productKey: string,
    variantKey: string,
    patch: Partial<FormVariant>,
  ) => {
    setBatchProducts((prev) =>
      prev.map((p) =>
        p.key === productKey
          ? {
              ...p,
              variants: p.variants.map((v) => (v.key === variantKey ? { ...v, ...patch } : v)),
            }
          : p,
      ),
    );
  };

  const addBatchVariant = (productKey: string) => {
    setBatchProducts((prev) =>
      prev.map((p) =>
        p.key === productKey ? { ...p, variants: [...p.variants, newVariant()] } : p,
      ),
    );
  };

  const removeBatchVariant = (productKey: string, variantKey: string) => {
    setBatchProducts((prev) =>
      prev.map((p) =>
        p.key === productKey
          ? { ...p, variants: p.variants.filter((v) => v.key !== variantKey) }
          : p,
      ),
    );
  };

  const addBatchProduct = () => setBatchProducts((prev) => [...prev, newProduct()]);

  const removeBatchProduct = (key: string) =>
    setBatchProducts((prev) => (prev.length > 1 ? prev.filter((p) => p.key !== key) : prev));

  const submitBatchRestock = async () => {
    const deliveryFee = batchDelivery.trim() === "" ? 0 : Number(batchDelivery);
    if (!Number.isFinite(deliveryFee) || deliveryFee < 0) {
      return toast.error("Enter a valid delivery fee");
    }
    const { lines, error } = buildReceiptLines(batchProducts, stockGroups);
    if (error) return toast.error(error);
    if (lines.length === 0) return toast.error("Type the quantity received for at least one item");

    setSaving(true);
    try {
      // One call saves the whole shipment, or nothing if any line is wrong.
      const receipt = await recordStockReceipt({
        lines,
        deliveryFee,
        allocation: batchAllocation,
        supplier:
          batchSupplierId === OTHER_SUPPLIER ? batchSupplier.trim() || undefined : undefined,
        supplierId:
          batchSupplierId !== OTHER_SUPPLIER && batchSupplierId !== NO_SUPPLIER
            ? batchSupplierId
            : null,
        postExpense: batchPostExpense,
      });
      toast.success(
        `${receipt.code}: added ${receipt.unitsCount} unit(s) across ${receipt.itemsCount} variant(s)` +
          (receipt.expensePosted
            ? ` · expense ${formatPrice(round2(receipt.goodsTotal + receipt.deliveryFee))}`
            : ""),
      );
      setBatchOpen(false);
      setBatchDelivery("");
      setBatchAllocation("value");
      setBatchSupplierId(NO_SUPPLIER);
      setBatchSupplier("");
      setBatchPostExpense(true);
      setBatchProducts([newProduct()]);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the shipment");
    } finally {
      setSaving(false);
    }
  };

  const toggleArchive = async (item: StockItem) => {
    try {
      await updateStockItem(item.id, { archived: !item.archived });
      toast.success(item.archived ? `${item.sku} restored` : `${item.sku} archived`);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the item");
    }
  };

  const exportCsv = () => {
    downloadFile(
      `stock-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsv(
        items.map((item) => ({
          SKU: item.sku,
          Item: item.name,
          Category: item.category,
          Size: item.size,
          Color: item.color,
          Cost: item.cost,
          Price: item.price,
          "Stock in": item.stockIn,
          Sold: item.sold,
          "Stock left": stockLeft(item),
          "Stock value": round2(stockLeft(item) * item.cost),
          "Profit per item": round2(item.price - item.cost),
          Archived: item.archived ? "yes" : "no",
        })),
      ),
      "text/csv",
    );
  };

  // Live preview of how the delivery fee is shared across the shipment.
  const batchFee = Math.max(Number(batchDelivery) || 0, 0);
  const batchRows = previewLines(batchProducts);
  const batchShares = allocateDelivery(batchRows, batchFee, batchAllocation).shares;
  const batchGoods = batchRows.reduce((sum, row) => sum + row.quantity * row.unitCost, 0);
  const batchByProduct = batchProducts.map((_, productIdx) => {
    let units = 0;
    let goods = 0;
    let delivery = 0;
    batchRows.forEach((row, rowIdx) => {
      if (row.productIndex !== productIdx) return;
      units += row.quantity;
      goods += row.quantity * row.unitCost;
      delivery += batchShares[rowIdx]?.share ?? 0;
    });
    return { units, goods, delivery };
  });

  return (
    <AdminShell
      title="Stock"
      description="Quantity changes only — products are created on the Products page."
      actions={
        <>
          <Button
            size="sm"
            onClick={() => {
              setBatchOpen(true);
              setBatchDelivery("");
              setBatchAllocation("value");
              setBatchSupplierId(NO_SUPPLIER);
              setBatchSupplier("");
              setBatchPostExpense(true);
              setBatchProducts([newProduct()]);
            }}
          >
            <PackagePlus className="mr-2 h-4 w-4" />
            New stock batch
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={visible.length === 0}
            onClick={() =>
              openLabels(
                visible.filter((item) => !item.archived).map((item) => ({ item, copies: 0 })),
              )
            }
          >
            <Tag className="mr-2 h-4 w-4" />
            Labels
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" size="sm" onClick={load} disabled={isLoading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Units in stock"
          value={String(totals.units)}
          hint={`${totals.skus} SKUs`}
          icon={Boxes}
        />
        <StatCard
          label="Stock value (cost)"
          value={formatPrice(totals.value)}
          hint="Money sitting on the shelf"
          icon={DollarSign}
        />
        <StatCard
          label="Potential sales"
          value={formatPrice(totals.potential)}
          hint={`${formatPrice(totals.potential - totals.value)} profit if all sells`}
          icon={TrendingUp}
          tone="good"
        />
        <StatCard
          label="Low stock"
          value={String(totals.low)}
          hint="At or below the alert level"
          icon={AlertTriangle}
          tone={totals.low > 0 ? "warn" : "default"}
        />
      </div>

      <Card className="mt-6">
        <CardContent className="space-y-4 pt-6">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:min-w-[220px] sm:flex-1">
              <Label htmlFor="stock-search" className="text-xs text-muted-foreground">
                Search
              </Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  id="stock-search"
                  className="pl-8"
                  placeholder="SKU, name, size, colour…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </div>

            <div className="w-full sm:w-auto">
              <Label className="text-xs text-muted-foreground">Category</Label>
              <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                <SelectTrigger className="w-full sm:w-[180px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category} value={category}>
                      {category}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <label className="flex items-center gap-2 pb-2 text-sm">
              <Switch checked={onlyLowStock} onCheckedChange={setOnlyLowStock} />
              Low stock only
            </label>
            <label className="flex items-center gap-2 pb-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} />
              Show archived
            </label>
          </div>

          {/* Phones: one card per item with big, thumb-sized actions */}
          <div className="space-y-3 md:hidden">
            {isLoading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Loading stock…</p>
            ) : visible.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {items.length === 0 ? (
                  <>
                    No stock yet. Add one in{" "}
                    <Link
                      to="/admin/products/new"
                      className="font-medium text-foreground underline"
                    >
                      Products → Add product
                    </Link>
                    .
                  </>
                ) : (
                  "No items match this filter."
                )}
              </p>
            ) : (
              visible.map((item) => {
                const left = stockLeft(item);
                const tone =
                  left <= 0
                    ? "bg-red-100 text-red-700"
                    : isLowStock(item)
                      ? "bg-amber-100 text-amber-700"
                      : "bg-emerald-100 text-emerald-700";
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border p-3 ${item.archived ? "opacity-50" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{item.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {[item.size, item.color, item.category].filter(Boolean).join(" · ")}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          {item.sku}
                        </p>
                      </div>
                      <div className={`shrink-0 rounded-lg px-3 py-1.5 text-center ${tone}`}>
                        <p className="text-xl font-semibold leading-none tabular-nums">{left}</p>
                        <p className="text-[10px] uppercase">left</p>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                      <div className="rounded-md bg-muted/50 py-1.5">
                        <p className="text-muted-foreground">Cost</p>
                        <p className="font-medium tabular-nums">{formatPrice(item.cost)}</p>
                      </div>
                      <div className="rounded-md bg-muted/50 py-1.5">
                        <p className="text-muted-foreground">Price</p>
                        <p className="font-medium tabular-nums">{formatPrice(item.price)}</p>
                      </div>
                      <div className="rounded-md bg-muted/50 py-1.5">
                        <p className="text-muted-foreground">Sold</p>
                        <p className="font-medium tabular-nums">{item.sold}</p>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <Button className="h-11" onClick={() => openRestock(item)}>
                        <PackagePlus className="mr-2 h-4 w-4" /> Restock
                      </Button>
                      <Button variant="outline" className="h-11" onClick={() => openWriteOff(item)}>
                        <PackageMinus className="mr-2 h-4 w-4" /> Count / write off
                      </Button>
                      <Button variant="ghost" className="h-10" onClick={() => openEdit(item)}>
                        <Pencil className="mr-2 h-4 w-4" /> Edit
                      </Button>
                      <Button variant="ghost" className="h-10" onClick={() => toggleArchive(item)}>
                        {item.archived ? "Restore" : "Archive"}
                      </Button>
                      <Button
                        variant="ghost"
                        className="col-span-2 h-10"
                        onClick={() =>
                          openLabels([{ item, copies: Math.max(Math.min(left, 50), 1) }])
                        }
                      >
                        <Tag className="mr-2 h-4 w-4" /> Price labels
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead>Item</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="text-right">In</TableHead>
                  <TableHead className="text-right">Sold</TableHead>
                  <TableHead className="text-right">Left</TableHead>
                  <TableHead
                    className="text-right"
                    title="Stock left × cost — money tied up on the shelf, not profit"
                  >
                    Value (cost)
                  </TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={10} className="py-10 text-center text-muted-foreground">
                      Loading stock…
                    </TableCell>
                  </TableRow>
                ) : visible.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={10} className="py-10 text-center text-muted-foreground">
                      {items.length === 0 ? (
                        <>
                          No stock yet — every product you create on{" "}
                          <Link
                            to="/admin/products/new"
                            className="font-medium text-foreground underline underline-offset-2"
                          >
                            Products → Add product
                          </Link>{" "}
                          shows up here automatically.
                        </>
                      ) : (
                        "No items match this filter."
                      )}
                    </TableCell>
                  </TableRow>
                ) : (
                  visible.map((item) => {
                    const left = stockLeft(item);
                    return (
                      <TableRow key={item.id} className={item.archived ? "opacity-50" : undefined}>
                        <TableCell className="font-mono text-xs">{item.sku}</TableCell>
                        <TableCell>
                          {item.productId ? (
                            <Link
                              to="/admin/products/$id"
                              params={{ id: item.productId }}
                              title="Rename on the Products page"
                              className="font-medium text-foreground underline-offset-2 hover:underline"
                            >
                              {item.name}
                            </Link>
                          ) : (
                            <span className="font-medium">{item.name}</span>
                          )}
                          <div className="text-xs text-muted-foreground">
                            {[item.size, item.color, item.category].filter(Boolean).join(" · ")}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPrice(item.cost)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPrice(item.price)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-emerald-600">
                          {formatPrice(round2(item.price - item.cost))}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{item.stockIn}</TableCell>
                        <TableCell className="text-right tabular-nums">{item.sold}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {left <= 0 ? (
                            <Badge variant="outline" className="border-red-200 text-red-700">
                              {left}
                            </Badge>
                          ) : isLowStock(item) ? (
                            <Badge variant="outline" className="border-amber-200 text-amber-700">
                              {left}
                            </Badge>
                          ) : (
                            left
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPrice(Math.max(left, 0) * item.cost)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openRestock(item)}
                              title="Restock"
                            >
                              <PackagePlus className="h-4 w-4" />
                              <span className="sr-only">Restock {item.sku}</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                openLabels([{ item, copies: Math.max(Math.min(left, 50), 1) }])
                              }
                              title="Price labels"
                            >
                              <Tag className="h-4 w-4" />
                              <span className="sr-only">Price labels for {item.sku}</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openWriteOff(item)}
                              title="Stock count or write-off (damaged / lost)"
                            >
                              <PackageMinus className="h-4 w-4" />
                              <span className="sr-only">Write off {item.sku}</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openEdit(item)}
                              title="Edit"
                            >
                              <Pencil className="h-4 w-4" />
                              <span className="sr-only">Edit {item.sku}</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-xs"
                              onClick={() => toggleArchive(item)}
                            >
                              {item.archived ? "Restore" : "Archive"}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Edit — stock-hygiene fields only; product details live on the Products page */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${editing.sku}` : "Edit"}</DialogTitle>
            <DialogDescription>
              {editing
                ? `${editing.name} · ${editing.size} · ${editing.color || "no colour"} — change name, price or cost on the Products page.`
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="item-low">Alert when left ≤</Label>
              <Input
                id="item-low"
                type="number"
                min="0"
                value={form.lowStockAt}
                onChange={(event) => setForm({ ...form, lowStockAt: event.target.value })}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="item-note">Note (optional)</Label>
              <Textarea
                id="item-note"
                rows={2}
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
                placeholder="e.g. supplier stopped making this colour"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={submitForm} disabled={saving}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Restock */}
      <Dialog
        open={restockTarget !== null}
        onOpenChange={(open) => !open && setRestockTarget(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Restock {restockTarget?.sku}</DialogTitle>
            <DialogDescription>
              {restockTarget
                ? `${restockTarget.name} · ${restockTarget.size} · ${restockTarget.color || "no colour"} — ${stockLeft(restockTarget)} left`
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <Label htmlFor="restock-qty">Quantity received</Label>
                <Input
                  id="restock-qty"
                  type="number"
                  min="1"
                  value={restockQty}
                  onChange={(event) => setRestockQty(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="restock-cost">Cost per item (no delivery)</Label>
                <Input
                  id="restock-cost"
                  type="number"
                  step="0.01"
                  min="0"
                  value={restockCost}
                  onChange={(event) => setRestockCost(event.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="restock-delivery">Delivery fee for this shipment (optional)</Label>
              <Input
                id="restock-delivery"
                type="number"
                step="0.01"
                min="0"
                value={restockDelivery}
                onChange={(event) => setRestockDelivery(event.target.value)}
                placeholder="0.00"
              />
              {(() => {
                const qty = Number(restockQty);
                const fee = Number(restockDelivery) || 0;
                if (!(fee > 0) || !Number.isInteger(qty) || qty <= 0) return null;
                const landed = (Number(restockCost) || 0) + fee / qty;
                return (
                  <p className="text-xs text-muted-foreground">
                    {formatPrice(fee)} ÷ {qty} = {formatPrice(round2(fee / qty))} delivery per item
                    → real cost {formatPrice(round2(landed))} per item
                  </p>
                );
              })()}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="restock-supplier">Supplier (optional)</Label>
              {suppliers.length ? (
                <Select value={restockSupplierId} onValueChange={setRestockSupplierId}>
                  <SelectTrigger id="restock-supplier">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SUPPLIER}>No supplier</SelectItem>
                    {suppliers.map((supplier) => (
                      <SelectItem key={supplier.id} value={supplier.id}>
                        {supplier.name}
                      </SelectItem>
                    ))}
                    <SelectItem value={OTHER_SUPPLIER}>Other (type a name)</SelectItem>
                  </SelectContent>
                </Select>
              ) : null}
              {restockSupplierId === OTHER_SUPPLIER ? (
                <Input
                  id={suppliers.length ? undefined : "restock-supplier"}
                  value={restockSupplier}
                  onChange={(event) => setRestockSupplier(event.target.value)}
                  placeholder="1688, Loda, Blue store…"
                />
              ) : null}
              {suppliers.length ? (
                <p className="text-xs text-muted-foreground">
                  The supplier picked here is remembered for this item.{" "}
                  <Link to="/admin/suppliers" className="text-primary">
                    Manage suppliers
                  </Link>
                </p>
              ) : null}
            </div>

            <label className="flex items-start gap-3 rounded-md border p-3 text-sm">
              <Switch checked={restockLabels} onCheckedChange={setRestockLabels} />
              <span>
                Print price labels for these pieces
                <span className="block text-xs text-muted-foreground">
                  Opens the label printer after saving, one label per piece.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-md border p-3 text-sm">
              <Switch checked={restockPostExpense} onCheckedChange={setRestockPostExpense} />
              <span>
                Record as an expense in Money
                <span className="block text-xs text-muted-foreground">
                  {formatPrice(
                    round2(
                      (Number(restockQty) || 0) * (Number(restockCost) || 0) +
                        (Number(restockDelivery) || 0),
                    ),
                  )}{" "}
                  {Number(restockDelivery) > 0 ? "(goods + delivery) " : ""}will be added to the
                  cash book as Inventory.
                </span>
              </span>
            </label>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setRestockTarget(null)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={submitRestock} disabled={saving}>
              {saving ? "Saving…" : "Add stock"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New stock batch — several different items from one shipment, one delivery fee */}
      <Dialog open={batchOpen} onOpenChange={(open) => !open && setBatchOpen(false)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>New stock batch</DialogTitle>
            <DialogDescription>
              One supplier shipment can hold different new items — add every item below and the
              delivery fee only once.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="batch-delivery">Delivery fee for this shipment (optional)</Label>
              <Input
                id="batch-delivery"
                type="number"
                step="0.01"
                min="0"
                value={batchDelivery}
                onChange={(event) => setBatchDelivery(event.target.value)}
                placeholder="0.00"
              />
              {batchFee > 0 ? (
                <div className="grid gap-2 pt-1">
                  <Label htmlFor="batch-allocation" className="text-xs">
                    Share the delivery fee across items
                  </Label>
                  <Select
                    value={batchAllocation}
                    onValueChange={(value) => setBatchAllocation(value as DeliveryAllocation)}
                  >
                    <SelectTrigger id="batch-allocation">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="value">By value (pricier items carry more)</SelectItem>
                      <SelectItem value="quantity">By quantity (same per unit)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Goods {formatPrice(round2(batchGoods))} + delivery{" "}
                    {formatPrice(round2(batchFee))} = {formatPrice(round2(batchGoods + batchFee))}{" "}
                    added to your stock cost.
                  </p>
                </div>
              ) : null}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="batch-supplier">Supplier (optional)</Label>
              {suppliers.length ? (
                <Select value={batchSupplierId} onValueChange={setBatchSupplierId}>
                  <SelectTrigger id="batch-supplier">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SUPPLIER}>No supplier</SelectItem>
                    {suppliers.map((supplier) => (
                      <SelectItem key={supplier.id} value={supplier.id}>
                        {supplier.name}
                      </SelectItem>
                    ))}
                    <SelectItem value={OTHER_SUPPLIER}>Other (type a name)</SelectItem>
                  </SelectContent>
                </Select>
              ) : null}
              {batchSupplierId === OTHER_SUPPLIER ? (
                <Input
                  id={suppliers.length ? undefined : "batch-supplier"}
                  value={batchSupplier}
                  onChange={(event) => setBatchSupplier(event.target.value)}
                  placeholder="1688, Loda, Blue store…"
                />
              ) : null}
            </div>

            <label className="flex items-start gap-3 rounded-md border p-3 text-sm">
              <Switch checked={batchPostExpense} onCheckedChange={setBatchPostExpense} />
              <span>
                Record as an expense in Money
                <span className="block text-xs text-muted-foreground">
                  Goods + delivery are added to the cash book as one Inventory expense.
                </span>
              </span>
            </label>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">Items in this shipment</p>
                <Button type="button" variant="outline" size="sm" onClick={addBatchProduct}>
                  <Plus className="mr-2 h-4 w-4" /> Add another item
                </Button>
              </div>
              {batchProducts.map((product, index) => {
                const isNewItem = product.groupKey === null;
                const hasNewVariant = product.variants.some((v) => v.stockItemId === null);
                const summary = batchByProduct[index];
                return (
                  <div key={product.key} className="grid gap-3 rounded-md border p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium text-muted-foreground">Item {index + 1}</p>
                      {batchProducts.length > 1 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeBatchProduct(product.key)}
                        >
                          Remove
                        </Button>
                      ) : null}
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="grid gap-2">
                        <Label className="text-xs">Item</Label>
                        <Select
                          value={product.groupKey ?? NEW_PRODUCT}
                          onValueChange={(value) => pickBatchProduct(product.key, value)}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NEW_PRODUCT}>New item (type a name)</SelectItem>
                            {stockGroups.map((group) => (
                              <SelectItem key={group.key} value={group.key}>
                                {group.name} · {group.category} ({group.items.length})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {isNewItem ? (
                        <div className="grid gap-2">
                          <Label className="text-xs">Item name</Label>
                          <Input
                            value={product.name}
                            onChange={(event) =>
                              updateBatchProduct(product.key, { name: event.target.value })
                            }
                            placeholder="Backless top"
                          />
                        </div>
                      ) : null}
                      {isNewItem ? (
                        <div className="grid gap-2">
                          <Label className="text-xs">Category</Label>
                          <Input
                            value={product.category}
                            onChange={(event) =>
                              updateBatchProduct(product.key, { category: event.target.value })
                            }
                            placeholder="Tops"
                          />
                        </div>
                      ) : null}
                      <div className="grid gap-2">
                        <Label className="text-xs">Cost per unit (same for every variant)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.cost}
                          onChange={(event) =>
                            updateBatchProduct(product.key, { cost: event.target.value })
                          }
                        />
                      </div>
                      {isNewItem || hasNewVariant ? (
                        <div className="grid gap-2">
                          <Label className="text-xs">Selling price (new variants)</Label>
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            value={product.price}
                            onChange={(event) =>
                              updateBatchProduct(product.key, { price: event.target.value })
                            }
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="grid gap-2">
                      <Label className="text-xs">Quantity received per colour / size</Label>
                      {product.variants.map((variant) => (
                        <div key={variant.key} className="flex items-center gap-2">
                          {variant.stockItemId ? (
                            <p className="min-w-0 flex-1 truncate text-sm">
                              {[variant.size, variant.color].filter(Boolean).join(" · ") ||
                                "no size / colour"}
                              <span className="ml-2 text-xs text-muted-foreground">
                                {variant.left} left
                              </span>
                            </p>
                          ) : (
                            <>
                              <Input
                                className="min-w-0 flex-1"
                                aria-label="Size"
                                placeholder="Size (Free Size)"
                                value={variant.size}
                                onChange={(event) =>
                                  updateBatchVariant(product.key, variant.key, {
                                    size: event.target.value,
                                  })
                                }
                              />
                              <Input
                                className="min-w-0 flex-1"
                                aria-label="Color"
                                placeholder="Color (White)"
                                value={variant.color}
                                onChange={(event) =>
                                  updateBatchVariant(product.key, variant.key, {
                                    color: event.target.value,
                                  })
                                }
                              />
                            </>
                          )}
                          <Input
                            className="w-20 shrink-0"
                            type="number"
                            min="0"
                            step="1"
                            aria-label="Quantity received"
                            placeholder="Qty"
                            value={variant.quantity}
                            onChange={(event) =>
                              updateBatchVariant(product.key, variant.key, {
                                quantity: event.target.value,
                              })
                            }
                          />
                          {variant.stockItemId === null && product.variants.length > 1 ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => removeBatchVariant(product.key, variant.key)}
                            >
                              ✕
                            </Button>
                          ) : null}
                        </div>
                      ))}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        onClick={() => addBatchVariant(product.key)}
                      >
                        <Plus className="mr-2 h-4 w-4" /> Add color / size
                      </Button>
                    </div>

                    {summary.units > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {summary.units} unit(s) · goods {formatPrice(round2(summary.goods))}
                        {batchFee > 0
                          ? ` + delivery ${formatPrice(round2(summary.delivery))} → ${formatPrice(
                              round2((summary.goods + summary.delivery) / summary.units),
                            )} each`
                          : ""}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={submitBatchRestock} disabled={saving}>
              {saving ? "Saving…" : "Add stock batch"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Write-off — damaged / lost units */}
      <Dialog
        open={writeOffTarget !== null}
        onOpenChange={(open) => !open && setWriteOffTarget(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Adjust stock {writeOffTarget?.sku}</DialogTitle>
            <DialogDescription>
              {writeOffTarget
                ? `${writeOffTarget.name} · ${writeOffTarget.size} · ${writeOffTarget.color || "no colour"} — ${stockLeft(writeOffTarget)} left`
                : null}{" "}
              Every change is saved with its reason in the movement history.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <Label htmlFor="writeoff-qty">
                  {writeOffReason === "recount" ? "Counted on the shelf" : "Quantity to remove"}
                </Label>
                <Input
                  id="writeoff-qty"
                  type="number"
                  min={writeOffReason === "recount" ? "0" : "1"}
                  value={writeOffQty}
                  onChange={(event) => setWriteOffQty(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="writeoff-reason">Reason</Label>
                <Select
                  value={writeOffReason}
                  onValueChange={(v) => {
                    const reason = v as WriteOffReason;
                    setWriteOffReason(reason);
                    if (writeOffTarget) {
                      setWriteOffQty(
                        reason === "recount" ? String(Math.max(stockLeft(writeOffTarget), 0)) : "1",
                      );
                    }
                  }}
                >
                  <SelectTrigger id="writeoff-reason">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(WRITE_OFF_LABEL) as WriteOffReason[]).map((reason) => (
                      <SelectItem key={reason} value={reason}>
                        {WRITE_OFF_LABEL[reason]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="writeoff-note">Note (optional)</Label>
              <Input
                id="writeoff-note"
                value={writeOffNote}
                onChange={(event) => setWriteOffNote(event.target.value)}
                placeholder="e.g. zipper broken, found during stock count"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setWriteOffTarget(null)} disabled={saving}>
              Cancel
            </Button>
            <Button
              onClick={submitWriteOff}
              disabled={saving}
              variant={writeOffReason === "recount" ? "default" : "destructive"}
            >
              {saving ? "Saving…" : writeOffReason === "recount" ? "Save count" : "Write off"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <LabelDialog open={labelsOpen} onOpenChange={setLabelsOpen} requests={labelRequests} />
    </AdminShell>
  );
}
