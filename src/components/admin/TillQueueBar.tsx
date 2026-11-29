import { useState } from "react";
import { CloudOff, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPrice } from "@/lib/format";
import { provisionalSale } from "@/lib/pos/offlineQueue";
import type { useTillQueue } from "@/hooks/useTillQueue";

type TillQueue = ReturnType<typeof useTillQueue>;

/** Offline banner and the list of sales waiting to sync, shown above the till. */
export function TillQueueBar({
  till,
  stockCachedAt,
}: {
  till: TillQueue;
  /** When the till is running on cached stock, the time it was saved. */
  stockCachedAt?: string | null;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const pending = till.queue.filter((item) => item.status === "pending");
  const failed = till.queue.filter((item) => item.status === "failed");
  if (till.online && !stockCachedAt && till.queue.length === 0) return null;

  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      {!till.online || stockCachedAt ? (
        <p className="flex items-start gap-2">
          <CloudOff className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {till.online ? "Can't reach the server." : "No internet."} Sales are kept on this device
            and sent when the connection is back.
            {stockCachedAt
              ? ` Stock shown is from ${new Date(stockCachedAt).toLocaleString()}.`
              : ""}
          </span>
        </p>
      ) : null}

      {pending.length ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            <b>{pending.length}</b> sale{pending.length === 1 ? "" : "s"} waiting to sync (
            {formatPrice(
              pending.reduce(
                (sum, item) => sum + provisionalSale(item.input, item.queuedAt).total,
                0,
              ),
            )}
            )
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void till.retry()}
            disabled={till.syncing}
          >
            {till.syncing ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            )}
            Sync now
          </Button>
        </div>
      ) : null}

      {failed.length ? (
        <div className="space-y-1.5">
          <p className="font-medium text-red-800">
            {failed.length} offline sale{failed.length === 1 ? "" : "s"} could not be saved:
          </p>
          <ul className="space-y-1.5">
            {failed.map((item) => {
              const sale = provisionalSale(item.input, item.queuedAt);
              return (
                <li key={item.id} className="rounded-md border border-red-200 bg-white p-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">
                        {sale.code} · {formatPrice(sale.total)} · {sale.soldAt}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {sale.items.map((line) => `${line.qty} × ${line.name}`).join(", ")}
                      </p>
                      <p className="text-xs text-red-700">{item.error}</p>
                    </div>
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void till.retry()}
                        disabled={till.syncing}
                      >
                        Retry
                      </Button>
                      {confirming === item.id ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => {
                            till.discard(item.id);
                            setConfirming(null);
                          }}
                        >
                          Delete sale
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirming(item.id)}
                          title="Delete this offline sale"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-amber-900">
            Usually the item sold out meanwhile. Restock or fix the item in Stock, then Retry. If
            you delete it, enter the sale again by hand. The money was already taken.
          </p>
        </div>
      ) : null}
    </div>
  );
}
