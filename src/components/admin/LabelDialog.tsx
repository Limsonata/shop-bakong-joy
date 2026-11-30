import { useEffect, useMemo, useState } from "react";
import { Printer } from "lucide-react";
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
import { labelsDataUrl, printOrShareLabels, type LabelRequest } from "@/lib/pos/labels";
import { stockLabel, type StockItem } from "@/lib/pos/types";

/**
 * Choose how many price labels to print for each item, preview them and
 * print (computer) or share to the SunPrint app (phone).
 */
export function LabelDialog({
  open,
  onOpenChange,
  requests,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Items with the starting number of copies. */
  requests: LabelRequest[];
}) {
  const [copies, setCopies] = useState<Record<string, string>>({});

  useEffect(() => {
    if (open) {
      setCopies(Object.fromEntries(requests.map((r) => [r.item.id, String(r.copies)])));
    }
  }, [open, requests]);

  const chosen = useMemo(
    () =>
      requests
        .map(({ item }) => ({
          item,
          copies: Math.max(Math.floor(Number(copies[item.id]) || 0), 0),
        }))
        .filter((request) => request.copies > 0),
    [requests, copies],
  );
  const total = chosen.reduce((sum, request) => sum + request.copies, 0);

  // Preview the first label of each item (the full strip can be long).
  const preview = useMemo(() => {
    if (!open || !chosen.length) return null;
    try {
      return labelsDataUrl(chosen.slice(0, 3).map(({ item }) => ({ item, copies: 1 })));
    } catch {
      return null;
    }
  }, [open, chosen]);

  const print = async () => {
    try {
      const result = await printOrShareLabels(chosen);
      if (result !== "cancelled") onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not print the labels");
    }
  };

  const setOne = (item: StockItem, value: string) =>
    setCopies((current) => ({ ...current, [item.id]: value }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Print price labels</DialogTitle>
          <DialogDescription>
            58 mm labels with the price and a SKU barcode for the scanner. On a phone this opens the
            share sheet: pick SunPrint.
          </DialogDescription>
        </DialogHeader>

        <ul className="max-h-[35vh] divide-y overflow-y-auto rounded-md border text-sm">
          {requests.map(({ item }) => (
            <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="min-w-0">
                <span className="block truncate">{stockLabel(item)}</span>
                <span className="font-mono text-xs text-muted-foreground">{item.sku}</span>
              </span>
              <Input
                type="number"
                min={0}
                max={200}
                aria-label={`Labels for ${stockLabel(item)}`}
                className="h-8 w-[72px] text-right"
                value={copies[item.id] ?? "0"}
                onChange={(event) => setOne(item, event.target.value)}
              />
            </li>
          ))}
        </ul>

        {preview ? (
          <div className="rounded-md border bg-muted/30 p-2">
            <img
              src={preview}
              alt="Label preview"
              className="mx-auto w-full max-w-[288px] bg-white"
            />
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void print()} disabled={total === 0 || total > 200}>
            <Printer className="mr-2 h-4 w-4" />
            Print {total} label{total === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
