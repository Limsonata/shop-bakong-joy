import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { HandCoins, Phone, Plus, RefreshCw, Truck } from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { FailedDeliveryDialog } from "@/components/admin/FailedDeliveryDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  listCouriers,
  listRemittances,
  recordRemittance,
  saveCourier,
  type CodRemittance,
  type Courier,
} from "@/lib/pos/cod";
import { listCodSales, updateSale } from "@/lib/pos/store";
import { PAYMENT_METHODS, courierDue, round2, type Sale } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/cod")({
  head: () => ({ meta: [{ title: "COD & couriers - Admin" }] }),
  component: CodPage,
});

const NO_COURIER = "__none";

function CodPage() {
  const [sales, setSales] = useState<Sale[]>([]);
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [remittances, setRemittances] = useState<CodRemittance[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [courierName, setCourierName] = useState("");
  const [courierPhone, setCourierPhone] = useState("");

  const [handover, setHandover] = useState<{ courierId: string; saleIds: string[] } | null>(null);
  const [fee, setFee] = useState("0");
  const [method, setMethod] = useState("cash");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [failTarget, setFailTarget] = useState<Sale | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [nextSales, nextCouriers, nextRemittances] = await Promise.all([
        listCodSales(),
        listCouriers(true),
        listRemittances(),
      ]);
      setSales(nextSales);
      setCouriers(nextCouriers);
      setRemittances(nextRemittances);
      setSelected(new Set());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load COD deliveries");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const courierById = useMemo(() => new Map(couriers.map((c) => [c.id, c])), [couriers]);
  const activeCouriers = couriers.filter((c) => !c.archived);

  const groups = useMemo(() => {
    const map = new Map<string, Sale[]>();
    for (const sale of sales) {
      const key = sale.courierId && courierById.has(sale.courierId) ? sale.courierId : NO_COURIER;
      map.set(key, [...(map.get(key) ?? []), sale]);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === NO_COURIER
        ? 1
        : b === NO_COURIER
          ? -1
          : (courierById.get(a)?.name ?? "").localeCompare(courierById.get(b)?.name ?? ""),
    );
  }, [sales, courierById]);

  const total = round2(sales.reduce((sum, sale) => sum + courierDue(sale), 0));
  const oldest = sales[0]?.soldAt ?? null;

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const addCourier = async () => {
    if (!courierName.trim()) return toast.error("Enter the courier's name");
    try {
      await saveCourier({ name: courierName, phone: courierPhone });
      setCourierName("");
      setCourierPhone("");
      toast.success("Courier added");
      setCouriers(await listCouriers(true));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add the courier");
    }
  };

  const toggleArchived = async (courier: Courier) => {
    try {
      await saveCourier({ name: courier.name, archived: !courier.archived }, courier.id);
      setCouriers(await listCouriers(true));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the courier");
    }
  };

  const assign = async (sale: Sale, courierId: string) => {
    try {
      const updated = await updateSale(sale.id, { courierId });
      setSales((current) => current.map((s) => (s.id === sale.id ? updated : s)));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not set the courier");
    }
  };

  const openHandover = (courierKey: string, groupSales: Sale[]) => {
    const picked = groupSales.filter((sale) => selected.has(sale.id));
    const chosen = picked.length ? picked : groupSales;
    setHandover({
      courierId: courierKey === NO_COURIER ? (activeCouriers[0]?.id ?? "") : courierKey,
      saleIds: chosen.map((sale) => sale.id),
    });
    // Delivery fees charged on in-store sales are usually what the courier keeps.
    setFee(String(round2(chosen.reduce((sum, sale) => sum + sale.deliveryFee, 0))));
    setMethod("cash");
    setNote("");
  };

  const handoverSales = handover ? sales.filter((sale) => handover.saleIds.includes(sale.id)) : [];
  const handoverDue = round2(handoverSales.reduce((sum, sale) => sum + courierDue(sale), 0));
  const feeValue = Number(fee);
  const received = round2(handoverDue - (Number.isFinite(feeValue) ? feeValue : 0));

  const submitHandover = async () => {
    if (!handover) return;
    if (!handover.courierId) return toast.error("Pick the courier");
    if (!Number.isFinite(feeValue) || feeValue < 0) return toast.error("Enter a valid courier fee");
    if (feeValue > handoverDue) return toast.error("The fee is more than the cash collected");
    setSaving(true);
    try {
      const result = await recordRemittance({
        courierId: handover.courierId,
        saleIds: handover.saleIds,
        fee: feeValue,
        method,
        note,
      });
      toast.success(
        `Handover recorded: ${formatPrice(result.cashReceived)} in the cash book from ${result.saleCount} deliver${result.saleCount === 1 ? "y" : "ies"}`,
      );
      setHandover(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the handover");
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminShell
      title="COD & couriers"
      description="Cash on delivery still with couriers, and the handovers they made."
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          label="With couriers"
          value={formatPrice(total)}
          hint={`${sales.length} deliver${sales.length === 1 ? "y" : "ies"} not handed over`}
          icon={HandCoins}
          tone={total > 0 ? "warn" : "default"}
        />
        <StatCard
          label="Oldest"
          value={oldest ?? "—"}
          hint="Delivered and still not handed over"
          tone={oldest ? "warn" : "default"}
        />
        <StatCard
          label="Handed over (last 60)"
          value={formatPrice(round2(remittances.reduce((sum, r) => sum + r.cashReceived, 0)))}
          hint={`${formatPrice(round2(remittances.reduce((sum, r) => sum + r.fee, 0)))} courier fees`}
          icon={Truck}
        />
      </div>

      {loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : sales.length === 0 ? (
        <Card className="mt-6">
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No cash waiting with couriers. When a COD delivery arrives, mark it delivered (online
            orders) or press "Courier has the cash" on the sale (Admin → Sales).
          </CardContent>
        </Card>
      ) : (
        <div className="mt-6 space-y-4">
          {groups.map(([key, groupSales]) => {
            const courier = courierById.get(key);
            const due = round2(groupSales.reduce((sum, sale) => sum + courierDue(sale), 0));
            const pickedCount = groupSales.filter((sale) => selected.has(sale.id)).length;
            return (
              <Card key={key}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-3">
                  <div>
                    <CardTitle className="text-base">
                      {courier?.name ?? "Courier not set"}
                    </CardTitle>
                    <CardDescription>
                      {formatPrice(due)} from {groupSales.length} deliver
                      {groupSales.length === 1 ? "y" : "ies"}
                      {courier?.phone ? ` · ${courier.phone}` : ""}
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    {courier?.phone ? (
                      <Button size="icon" variant="ghost" asChild>
                        <a href={`tel:${courier.phone}`} aria-label={`Call ${courier.name}`}>
                          <Phone className="h-4 w-4" />
                        </a>
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      onClick={() => openHandover(key, groupSales)}
                      disabled={key === NO_COURIER && activeCouriers.length === 0}
                    >
                      <HandCoins className="mr-2 h-4 w-4" />
                      {pickedCount ? `Hand over ${pickedCount}` : "Hand over all"}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <ul className="divide-y">
                    {groupSales.map((sale) => (
                      <li key={sale.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                        <Checkbox
                          checked={selected.has(sale.id)}
                          onCheckedChange={(checked) => toggle(sale.id, checked === true)}
                          aria-label={`Select ${sale.code}`}
                        />
                        <div className="min-w-0 flex-1">
                          <p>
                            <span className="font-mono text-xs text-muted-foreground">
                              {sale.code}
                            </span>{" "}
                            <span className="font-medium">{sale.customerName}</span>
                            {sale.channel === "online" ? (
                              <Badge variant="outline" className="ml-2 text-muted-foreground">
                                online
                              </Badge>
                            ) : null}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {[sale.soldAt, sale.phone, sale.city].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        {key === NO_COURIER && activeCouriers.length ? (
                          <Select onValueChange={(value) => void assign(sale, value)}>
                            <SelectTrigger className="h-8 w-[140px] text-xs">
                              <SelectValue placeholder="Which courier?" />
                            </SelectTrigger>
                            <SelectContent>
                              {activeCouriers.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : null}
                        <span className="font-semibold tabular-nums">
                          {formatPrice(courierDue(sale))}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => setFailTarget(sale)}
                        >
                          Returned
                        </Button>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Handovers</CardTitle>
            <CardDescription>
              Each one is in the cash book on the day it was recorded.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {remittances.length === 0 ? (
              <p className="text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="divide-y text-sm">
                {remittances.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p>
                        {r.courierName} · {r.saleCount} deliver{r.saleCount === 1 ? "y" : "ies"}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {r.remittedOn} · {r.method}
                        {r.note ? ` · ${r.note}` : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold tabular-nums">{formatPrice(r.cashReceived)}</p>
                      {r.fee > 0 ? (
                        <p className="text-xs text-muted-foreground">
                          {formatPrice(r.amountDue)} − {formatPrice(r.fee)} fee
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Couriers</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void addCourier();
              }}
            >
              <Input
                className="min-w-[140px] flex-1"
                placeholder="Name, e.g. J&T or Dara"
                value={courierName}
                onChange={(event) => setCourierName(event.target.value)}
              />
              <Input
                className="w-[140px]"
                inputMode="tel"
                placeholder="Phone"
                value={courierPhone}
                onChange={(event) => setCourierPhone(event.target.value)}
              />
              <Button type="submit" variant="outline">
                <Plus className="mr-2 h-4 w-4" />
                Add
              </Button>
            </form>
            {couriers.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add the couriers you use.</p>
            ) : (
              <ul className="divide-y text-sm">
                {couriers.map((courier) => (
                  <li key={courier.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className={courier.archived ? "text-muted-foreground line-through" : ""}>
                      {courier.name}
                      {courier.phone ? (
                        <span className="text-xs text-muted-foreground"> · {courier.phone}</span>
                      ) : null}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => void toggleArchived(courier)}>
                      {courier.archived ? "Restore" : "Archive"}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={handover !== null} onOpenChange={(open) => (open ? null : setHandover(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Courier hands over cash</DialogTitle>
            <DialogDescription>
              {handoverSales.length} deliver{handoverSales.length === 1 ? "y" : "ies"} ·{" "}
              {formatPrice(handoverDue)} collected from customers.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label>Courier</Label>
              <Select
                value={handover?.courierId ?? ""}
                onValueChange={(value) =>
                  setHandover((current) => (current ? { ...current, courierId: value } : current))
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Pick the courier" />
                </SelectTrigger>
                <SelectContent>
                  {activeCouriers.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="cod-fee">Courier keeps (fee)</Label>
                <Input
                  id="cod-fee"
                  type="number"
                  min={0}
                  step="0.01"
                  value={fee}
                  onChange={(event) => setFee(event.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>Paid to you by</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cod-note">Note (optional)</Label>
              <Input id="cod-note" value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
            <div className="rounded-md bg-muted/50 p-3 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Collected</span>
                <span className="tabular-nums">{formatPrice(handoverDue)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Courier fee (Delivery expense)</span>
                <span className="tabular-nums">
                  −{formatPrice(Number.isFinite(feeValue) ? feeValue : 0)}
                </span>
              </div>
              <div className="mt-1 flex justify-between border-t pt-1 font-medium">
                <span>You receive</span>
                <span className="tabular-nums">{formatPrice(received)}</span>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHandover(null)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void submitHandover()} disabled={saving || received < 0}>
              {saving ? "Saving…" : `Record ${formatPrice(received)}`}
            </Button>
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
