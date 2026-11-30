import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Pencil, Percent, Plus, RefreshCw, TicketPercent, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { formatPrice } from "@/lib/format";
import { allPages, cloud, cloudFail, PHASE6_MIGRATION } from "@/lib/pos/cloud";

export const Route = createFileRoute("/admin/promo-codes")({
  head: () => ({ meta: [{ title: "Promo codes - Admin" }] }),
  component: PromoCodesPage,
});

type CouponType = "percent" | "fixed";

interface CouponRow {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  min_order: number;
  max_uses: number | null;
  active: boolean;
  expires_at: string | null;
  description: string | null;
  created_at: string;
}

interface PromoUseRow {
  promo_code: string | null;
  discount: number | null;
  total: number;
  status: string;
}

interface UseStats {
  uses: number;
  discount: number;
  revenue: number;
}

interface CouponForm {
  code: string;
  type: CouponType;
  value: string;
  minOrder: string;
  maxUses: string;
  expires: string;
  active: boolean;
  description: string;
}

const EMPTY_FORM: CouponForm = {
  code: "",
  type: "percent",
  value: "10",
  minOrder: "0",
  maxUses: "",
  expires: "",
  active: true,
  description: "",
};

const round2 = (value: number) => Math.round(value * 100) / 100;

function offer(row: Pick<CouponRow, "type" | "value">): string {
  return row.type === "percent" ? `${Number(row.value)}% off` : `${formatPrice(row.value)} off`;
}

function dateInputValue(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function endsLabel(iso: string | null): string {
  if (!iso) return "No end date";
  return new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function hasEnded(coupon: CouponRow): boolean {
  return Boolean(coupon.expires_at && new Date(coupon.expires_at).getTime() < Date.now());
}

function PromoCodesPage() {
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  const [promoOrders, setPromoOrders] = useState<PromoUseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CouponRow | null>(null);
  const [form, setForm] = useState<CouponForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [couponResult, orders] = await Promise.all([
        cloud()
          .from("coupons")
          .select("id,code,type,value,min_order,max_uses,active,expires_at,description,created_at")
          .order("created_at", { ascending: false }),
        allPages<PromoUseRow>(
          "Could not load promo code uses",
          (from, to) =>
            cloud()
              .from("orders")
              .select("promo_code,discount,total,status")
              .not("promo_code", "is", null)
              .range(from, to),
          20_000,
          PHASE6_MIGRATION,
        ),
      ]);
      if (couponResult.error) {
        cloudFail("Could not load promo codes", couponResult.error, PHASE6_MIGRATION);
      }
      setCoupons((couponResult.data ?? []) as CouponRow[]);
      setPromoOrders(orders);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load promo codes");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const stats = useMemo(() => {
    const map = new Map<string, UseStats>();
    for (const order of promoOrders) {
      const code = order.promo_code?.toUpperCase();
      if (!code || order.status === "cancelled") continue;
      const row = map.get(code) ?? { uses: 0, discount: 0, revenue: 0 };
      row.uses += 1;
      row.discount = round2(row.discount + Number(order.discount ?? 0));
      row.revenue = round2(row.revenue + Number(order.total ?? 0));
      map.set(code, row);
    }
    return map;
  }, [promoOrders]);

  const totals = useMemo(() => {
    let uses = 0;
    let discount = 0;
    let revenue = 0;
    for (const row of stats.values()) {
      uses += row.uses;
      discount += row.discount;
      revenue += row.revenue;
    }
    return {
      active: coupons.filter((coupon) => coupon.active && !hasEnded(coupon)).length,
      uses,
      discount: round2(discount),
      revenue: round2(revenue),
    };
  }, [coupons, stats]);

  const openForm = (coupon: CouponRow | null) => {
    setEditing(coupon);
    setForm(
      coupon
        ? {
            code: coupon.code,
            type: coupon.type,
            value: String(coupon.value),
            minOrder: String(coupon.min_order),
            maxUses: coupon.max_uses == null ? "" : String(coupon.max_uses),
            expires: dateInputValue(coupon.expires_at),
            active: coupon.active,
            description: coupon.description ?? "",
          }
        : EMPTY_FORM,
    );
    setFormOpen(true);
  };

  const submit = async () => {
    const code = form.code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
      return toast.error("Use 3–30 letters, numbers, - or _ for the code");
    }
    const value = Number(form.value);
    if (!Number.isFinite(value) || value <= 0) return toast.error("Enter a discount above 0");
    if (form.type === "percent" && value > 100) {
      return toast.error("A percent discount cannot be more than 100");
    }
    const minOrder = Number(form.minOrder || "0");
    if (!Number.isFinite(minOrder) || minOrder < 0) {
      return toast.error("Minimum spend cannot be negative");
    }
    const maxUses = form.maxUses.trim() ? Number(form.maxUses) : null;
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
      return toast.error("Usage limit must be a whole number, or left empty");
    }
    const expiresAt = form.expires ? new Date(`${form.expires}T23:59:59.999`).toISOString() : null;

    const payload = {
      code,
      type: form.type,
      value,
      min_order: minOrder,
      max_uses: maxUses,
      active: form.active,
      expires_at: expiresAt,
      description: form.description.trim() || null,
      updated_at: new Date().toISOString(),
    };

    setSaving(true);
    try {
      const { error } = editing
        ? await cloud().from("coupons").update(payload).eq("id", editing.id)
        : await cloud().from("coupons").insert(payload);
      if (error) {
        if (error.code === "23505") throw new Error("A promo code with that name already exists");
        cloudFail("Could not save the promo code", error, PHASE6_MIGRATION);
      }
      toast.success(editing ? `${code} saved` : `${code} created`);
      setFormOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the promo code");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (coupon: CouponRow) => {
    setBusyId(coupon.id);
    try {
      const { error } = await cloud()
        .from("coupons")
        .update({ active: !coupon.active, updated_at: new Date().toISOString() })
        .eq("id", coupon.id);
      if (error) cloudFail("Could not update the promo code", error, PHASE6_MIGRATION);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the promo code");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (coupon: CouponRow) => {
    if (
      !window.confirm(
        `Delete promo code ${coupon.code}? Orders that already used it keep their discount.`,
      )
    ) {
      return;
    }
    setBusyId(coupon.id);
    try {
      const { error } = await cloud().from("coupons").delete().eq("id", coupon.id);
      if (error) cloudFail("Could not delete the promo code", error, PHASE6_MIGRATION);
      toast.success(`${coupon.code} deleted`);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the promo code");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AdminShell
      title="Promo codes"
      description="Discount codes for the online checkout. Customers type the code in their order summary."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" onClick={() => openForm(null)}>
            <Plus className="mr-2 h-4 w-4" />
            New code
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Active codes" value={String(totals.active)} icon={TicketPercent} />
          <StatCard label="Orders with a code" value={String(totals.uses)} icon={Percent} />
          <StatCard
            label="Discounts given"
            value={formatPrice(totals.discount)}
            hint="Cancelled orders are not counted"
            tone="warn"
          />
          <StatCard label="Revenue with codes" value={formatPrice(totals.revenue)} tone="good" />
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">All codes</CardTitle>
            <CardDescription>
              Uses and revenue are counted live from online orders. Pausing a code stops new uses
              but keeps its history.
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Offer</TableHead>
                  <TableHead>Minimum</TableHead>
                  <TableHead>Used</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Ends</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                      Loading promo codes…
                    </TableCell>
                  </TableRow>
                ) : coupons.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                      No promo codes yet. Create one with “New code”.
                    </TableCell>
                  </TableRow>
                ) : (
                  coupons.map((coupon) => {
                    const use = stats.get(coupon.code.toUpperCase());
                    const ended = hasEnded(coupon);
                    return (
                      <TableRow key={coupon.id}>
                        <TableCell>
                          <p className="font-mono font-semibold">{coupon.code}</p>
                          {coupon.description ? (
                            <p className="text-xs text-muted-foreground">{coupon.description}</p>
                          ) : null}
                        </TableCell>
                        <TableCell>{offer(coupon)}</TableCell>
                        <TableCell className="tabular-nums">
                          {coupon.min_order > 0 ? formatPrice(coupon.min_order) : "None"}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {use?.uses ?? 0}
                          {coupon.max_uses != null ? ` / ${coupon.max_uses}` : ""}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {formatPrice(use?.discount ?? 0)}
                        </TableCell>
                        <TableCell className="text-sm">{endsLabel(coupon.expires_at)}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            <Badge variant={coupon.active ? "default" : "secondary"}>
                              {coupon.active ? "Active" : "Paused"}
                            </Badge>
                            {ended ? <Badge variant="outline">Ended</Badge> : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => openForm(coupon)}
                              disabled={busyId === coupon.id}
                            >
                              <Pencil className="h-4 w-4" />
                              <span className="sr-only">Edit {coupon.code}</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void toggle(coupon)}
                              disabled={busyId === coupon.id}
                            >
                              {coupon.active ? "Pause" : "Resume"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600 hover:text-red-700"
                              onClick={() => void remove(coupon)}
                              disabled={busyId === coupon.id}
                            >
                              <Trash2 className="h-4 w-4" />
                              <span className="sr-only">Delete {coupon.code}</span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">How it works</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>
              The customer types the code in the order summary. We check it on the server, so a
              paused, ended or used-up code cannot get through even if it was applied earlier.
            </p>
            <p>
              A cancelled online order gives its use back. A fixed discount never makes an order
              cost less than zero.
            </p>
            <p>
              For a fixed discount, enter US dollars. Minimum spend is the item subtotal before the
              discount.
            </p>
          </CardContent>
        </Card>
      </div>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${editing.code}` : "New promo code"}</DialogTitle>
            <DialogDescription>
              Percent or fixed amount, with an optional minimum spend, end date and usage limit.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="promo-code">Code</Label>
              <Input
                id="promo-code"
                value={form.code}
                onChange={(event) =>
                  setForm((current) => ({ ...current, code: event.target.value.toUpperCase() }))
                }
                placeholder="WELCOME10"
                autoComplete="off"
                disabled={saving}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>Discount type</Label>
                <Select
                  value={form.type}
                  onValueChange={(value) =>
                    setForm((current) => ({ ...current, type: value as CouponType }))
                  }
                  disabled={saving}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">Percent off</SelectItem>
                    <SelectItem value="fixed">Fixed amount off</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="promo-value">
                  {form.type === "percent" ? "Percent" : "Amount (USD)"}
                </Label>
                <Input
                  id="promo-value"
                  type="number"
                  min={0}
                  step={form.type === "percent" ? 1 : 0.01}
                  max={form.type === "percent" ? 100 : undefined}
                  value={form.value}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, value: event.target.value }))
                  }
                  disabled={saving}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="promo-min">Minimum spend (USD)</Label>
                <Input
                  id="promo-min"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.minOrder}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, minOrder: event.target.value }))
                  }
                  disabled={saving}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="promo-max">Usage limit</Label>
                <Input
                  id="promo-max"
                  type="number"
                  min={1}
                  step={1}
                  value={form.maxUses}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, maxUses: event.target.value }))
                  }
                  placeholder="Unlimited"
                  disabled={saving}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="promo-expires">End date</Label>
                <Input
                  id="promo-expires"
                  type="date"
                  value={form.expires}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, expires: event.target.value }))
                  }
                  disabled={saving}
                />
              </div>
              <label className="flex items-end gap-3 pb-2 text-sm">
                <Switch
                  checked={form.active}
                  onCheckedChange={(checked) =>
                    setForm((current) => ({ ...current, active: checked }))
                  }
                  disabled={saving}
                />
                <span>
                  Active
                  <span className="block text-xs text-muted-foreground">
                    Paused codes cannot be used
                  </span>
                </span>
              </label>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="promo-note">Note (optional)</Label>
              <Input
                id="promo-note"
                value={form.description}
                onChange={(event) =>
                  setForm((current) => ({ ...current, description: event.target.value }))
                }
                placeholder="Where you shared this code"
                disabled={saving}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Create code"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminShell>
  );
}
