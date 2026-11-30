import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Factory,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatPrice } from "@/lib/format";
import { listStockItems } from "@/lib/pos/store";
import {
  DEFAULT_LEAD_TIME_DAYS,
  createSupplier,
  groupByProduct,
  listSuppliers,
  setItemsSupplier,
  supplierStats,
  supplierTelegramLink,
  updateSupplier,
  type ProductGroup,
  type Supplier,
  type SupplierInput,
  type SupplierStats,
} from "@/lib/pos/suppliers";
import { stockLeft, type StockItem } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/suppliers")({
  head: () => ({ meta: [{ title: "Suppliers - Admin" }] }),
  component: SuppliersPage,
});

const EMPTY_FORM: SupplierInput = {
  name: "",
  phone: "",
  telegram: "",
  address: "",
  leadTimeDays: DEFAULT_LEAD_TIME_DAYS,
  note: "",
  archived: false,
};

function SuppliersPage() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<StockItem[]>([]);
  const [stats, setStats] = useState<Map<string, SupplierStats>>(new Map());
  const [loading, setLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const [editing, setEditing] = useState<Supplier | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<SupplierInput>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [nextSuppliers, nextItems, nextStats] = await Promise.all([
        listSuppliers(true),
        listStockItems(false),
        supplierStats(),
      ]);
      setSuppliers(nextSuppliers);
      setItems(nextItems);
      setStats(nextStats);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load suppliers");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const products = useMemo(() => groupByProduct(items), [items]);
  const unassigned = products.filter((group) => group.rows.every((row) => !row.supplierId));
  const visible = suppliers.filter((supplier) => showArchived || !supplier.archived);

  const totals = useMemo(() => {
    let spent = 0;
    for (const entry of stats.values()) spent += entry.spent;
    return { spent, active: suppliers.filter((s) => !s.archived).length };
  }, [stats, suppliers]);

  const openForm = (supplier: Supplier | null) => {
    setEditing(supplier);
    setForm(
      supplier
        ? {
            name: supplier.name,
            phone: supplier.phone,
            telegram: supplier.telegram,
            address: supplier.address,
            leadTimeDays: supplier.leadTimeDays,
            note: supplier.note,
            archived: supplier.archived,
          }
        : EMPTY_FORM,
    );
    setFormOpen(true);
  };

  const submit = async () => {
    if (!form.name.trim()) return toast.error("Enter the supplier's name");
    if (!Number.isInteger(form.leadTimeDays) || form.leadTimeDays < 0) {
      return toast.error("Lead time must be a whole number of days");
    }
    setSaving(true);
    try {
      if (editing) await updateSupplier(editing.id, form);
      else await createSupplier(form);
      toast.success(editing ? "Supplier saved" : `${form.name.trim()} added`);
      setFormOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the supplier");
    } finally {
      setSaving(false);
    }
  };

  const assign = async (group: ProductGroup, supplierId: string | null) => {
    try {
      await setItemsSupplier(
        group.rows.map((row) => row.id),
        supplierId,
      );
      setItems((current) =>
        current.map((item) =>
          group.rows.some((row) => row.id === item.id) ? { ...item, supplierId } : item,
        ),
      );
      toast.success(supplierId ? `${group.name} linked` : `${group.name} removed`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change the supplier");
    }
  };

  return (
    <AdminShell
      title="Suppliers"
      description="Who you buy from, how long they take, and what you bought from each."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" onClick={() => openForm(null)}>
            <Plus className="mr-2 h-4 w-4" />
            Add supplier
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Suppliers" value={String(totals.active)} icon={Factory} />
        <StatCard
          label="Bought (recorded)"
          value={formatPrice(totals.spent)}
          hint="Restocks with a supplier picked"
        />
        <StatCard
          label="Products with no supplier"
          value={String(unassigned.length)}
          hint="Reorder uses a 7-day lead time for these"
          tone={unassigned.length > 0 ? "warn" : "default"}
        />
      </div>

      <Card className="mt-6">
        <CardContent className="space-y-4 pt-6">
          <div className="flex items-center justify-end gap-2 text-sm">
            <Switch id="show-archived" checked={showArchived} onCheckedChange={setShowArchived} />
            <Label htmlFor="show-archived">Show archived</Label>
          </div>
          {loading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Loading suppliers…</p>
          ) : visible.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">
              <p>No suppliers yet.</p>
              <Button className="mt-3" size="sm" onClick={() => openForm(null)}>
                <Plus className="mr-2 h-4 w-4" />
                Add your first supplier
              </Button>
            </div>
          ) : (
            <ul className="divide-y">
              {visible.map((supplier) => (
                <SupplierRow
                  key={supplier.id}
                  supplier={supplier}
                  stats={stats.get(supplier.id)}
                  products={products}
                  unassigned={unassigned}
                  open={open === supplier.id}
                  onToggle={() => setOpen(open === supplier.id ? null : supplier.id)}
                  onEdit={() => openForm(supplier)}
                  onAssign={assign}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${editing.name}` : "Add supplier"}</DialogTitle>
            <DialogDescription>
              Lead time is how many days an order usually takes to arrive.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="sup-name">Name</Label>
              <Input
                id="sup-name"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="e.g. Loda wholesale"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="sup-phone">Phone</Label>
                <Input
                  id="sup-phone"
                  inputMode="tel"
                  value={form.phone}
                  onChange={(event) => setForm({ ...form, phone: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sup-telegram">Telegram username</Label>
                <Input
                  id="sup-telegram"
                  value={form.telegram}
                  onChange={(event) => setForm({ ...form, telegram: event.target.value })}
                  placeholder="@name (optional)"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="sup-lead">Lead time (days)</Label>
                <Input
                  id="sup-lead"
                  type="number"
                  min={0}
                  max={365}
                  value={String(form.leadTimeDays)}
                  onChange={(event) =>
                    setForm({ ...form, leadTimeDays: Math.round(Number(event.target.value) || 0) })
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sup-address">Address / market</Label>
                <Input
                  id="sup-address"
                  value={form.address}
                  onChange={(event) => setForm({ ...form, address: event.target.value })}
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sup-note">Note</Label>
              <Textarea
                id="sup-note"
                rows={2}
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
                placeholder="Minimum order, payment terms…"
              />
            </div>
            {editing ? (
              <div className="flex items-center gap-2 text-sm">
                <Switch
                  id="sup-archived"
                  checked={form.archived ?? false}
                  onCheckedChange={(checked) => setForm({ ...form, archived: checked })}
                />
                <Label htmlFor="sup-archived">Archived (no longer used)</Label>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminShell>
  );
}

function SupplierRow({
  supplier,
  stats,
  products,
  unassigned,
  open,
  onToggle,
  onEdit,
  onAssign,
}: {
  supplier: Supplier;
  stats: SupplierStats | undefined;
  products: ProductGroup[];
  unassigned: ProductGroup[];
  open: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onAssign: (group: ProductGroup, supplierId: string | null) => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const linked = products.filter((group) =>
    group.rows.some((row) => row.supplierId === supplier.id),
  );
  const telegram = supplierTelegramLink(supplier);
  const term = search.trim().toLowerCase();
  const matches = term
    ? unassigned.filter((group) => group.name.toLowerCase().includes(term)).slice(0, 8)
    : [];

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-start gap-2 text-left"
          aria-expanded={open}
        >
          {open ? (
            <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{supplier.name}</span>
              <Badge variant="outline" className="text-muted-foreground">
                {supplier.leadTimeDays} day{supplier.leadTimeDays === 1 ? "" : "s"}
              </Badge>
              {supplier.archived ? (
                <Badge variant="outline" className="text-muted-foreground">
                  archived
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {[
                `${linked.length} product${linked.length === 1 ? "" : "s"}`,
                stats?.lastRestock ? `last restock ${stats.lastRestock.slice(0, 10)}` : null,
                supplier.address || null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        </button>
        <div className="flex items-center gap-2">
          <div className="text-right">
            <p className="font-semibold tabular-nums">{formatPrice(stats?.spent ?? 0)}</p>
            <p className="text-xs text-muted-foreground">{stats?.units ?? 0} units bought</p>
          </div>
          {supplier.phone ? (
            <Button size="icon" variant="ghost" asChild>
              <a href={`tel:${supplier.phone}`} aria-label={`Call ${supplier.name}`}>
                <Phone className="h-4 w-4" />
              </a>
            </Button>
          ) : null}
          {telegram ? (
            <Button size="icon" variant="ghost" asChild>
              <a href={telegram} target="_blank" rel="noreferrer" aria-label="Open Telegram">
                <Send className="h-4 w-4" />
              </a>
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={onEdit}>
            Edit
          </Button>
        </div>
      </div>

      {open ? (
        <div className="mt-3 space-y-3 rounded-md bg-muted/40 p-3 text-sm">
          {supplier.note ? <p className="italic text-muted-foreground">{supplier.note}</p> : null}
          <div>
            <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">
              Products from this supplier
            </p>
            {linked.length === 0 ? (
              <p className="text-muted-foreground">
                None yet. Add products below, or pick this supplier when you restock.
              </p>
            ) : (
              <ul className="divide-y rounded-md border bg-background">
                {linked.map((group) => (
                  <li
                    key={group.key}
                    className="flex items-center justify-between gap-2 px-3 py-1.5"
                  >
                    <span className="min-w-0 truncate">
                      {group.name}{" "}
                      <span className="text-xs text-muted-foreground">
                        · {group.rows.reduce((sum, row) => sum + Math.max(stockLeft(row), 0), 0)}{" "}
                        left
                      </span>
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      aria-label={`Remove ${group.name}`}
                      onClick={() => void onAssign(group, null)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">
              Add products with no supplier
            </p>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="bg-background pl-8"
                placeholder="Search product name"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            {matches.length ? (
              <ul className="mt-1 divide-y rounded-md border bg-background">
                {matches.map((group) => (
                  <li key={group.key}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-muted"
                      onClick={() => void onAssign(group, supplier.id)}
                    >
                      <span className="truncate">{group.name}</span>
                      <Plus className="h-4 w-4 text-muted-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : term ? (
              <p className="mt-1 text-xs text-muted-foreground">No unlinked product matches.</p>
            ) : null}
          </div>
          <Link to="/admin/reorder" className="text-xs text-primary">
            See what to reorder →
          </Link>
        </div>
      ) : null}
    </li>
  );
}
