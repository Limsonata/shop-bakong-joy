import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { formatPrice } from "@/lib/format";
import { failDelivery, type Courier } from "@/lib/pos/cod";
import { PAYMENT_METHODS, type Sale } from "@/lib/pos/types";

/**
 * "Returned by courier": the parcel came back. Cancels the sale (stock back
 * on the shelf), records the courier's fee, and cancels the online order.
 */
export function FailedDeliveryDialog({
  sale,
  couriers,
  onClose,
  onDone,
}: {
  sale: Sale | null;
  couriers: Courier[];
  onClose: () => void;
  onDone: () => void | Promise<void>;
}) {
  const [fee, setFee] = useState("0");
  const [feeMethod, setFeeMethod] = useState("cash");
  const [courierId, setCourierId] = useState("");
  const [keepDeposit, setKeepDeposit] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sale) return;
    setFee("0");
    setFeeMethod("cash");
    setCourierId(sale.courierId ?? "");
    setKeepDeposit(false);
    setNote("");
  }, [sale]);

  const deposit = sale && sale.codStatus !== "with_courier" ? sale.paid : 0;
  const active = couriers.filter((c) => !c.archived);

  const submit = async () => {
    if (!sale) return;
    const value = Number(fee);
    if (!Number.isFinite(value) || value < 0) return toast.error("Enter a valid courier fee");
    setSaving(true);
    try {
      await failDelivery({
        saleId: sale.id,
        fee: value,
        feeMethod,
        courierId: courierId || null,
        keepDeposit: keepDeposit && deposit > 0,
        note,
      });
      toast.success(`${sale.code} returned. Stock is back on the shelf.`);
      onClose();
      await onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the return");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={sale !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Returned by courier · {sale?.code}</DialogTitle>
          <DialogDescription>
            The sale is cancelled and its items go back in stock.
            {sale?.orderId ? " The online order is cancelled too." : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {active.length ? (
            <div className="grid gap-1.5">
              <Label>Courier</Label>
              <Select value={courierId} onValueChange={setCourierId}>
                <SelectTrigger>
                  <SelectValue placeholder="Which courier?" />
                </SelectTrigger>
                <SelectContent>
                  {active.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="fail-fee">Courier fee for the trip</Label>
              <Input
                id="fail-fee"
                type="number"
                min={0}
                step="0.01"
                value={fee}
                onChange={(event) => setFee(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>Fee paid by</Label>
              <Select value={feeMethod} onValueChange={setFeeMethod}>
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
          {deposit > 0 ? (
            <label className="flex items-start gap-3 rounded-md border p-3 text-sm">
              <Switch checked={keepDeposit} onCheckedChange={setKeepDeposit} />
              <span>
                Keep the {formatPrice(deposit)} deposit
                <span className="block text-xs text-muted-foreground">
                  Off: the deposit is recorded as refunded to the customer.
                </span>
              </span>
            </label>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="fail-note">Reason (optional)</Label>
            <Input
              id="fail-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="No answer, wrong address, refused…"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={saving}>
            {saving ? "Saving…" : "Record return"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
