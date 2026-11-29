import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { lowStockAfterSale, saleAlertText, sendOwnerAlert } from "@/lib/pos/alerts";
import {
  discardQueued,
  flushQueue,
  onQueueChange,
  readQueue,
  type QueuedSale,
} from "@/lib/pos/offlineQueue";
import { listStockItems } from "@/lib/pos/store";

/**
 * Offline sales waiting on this device, plus automatic syncing: when the page
 * opens, when the connection comes back, and every minute while any wait.
 * `onSynced` runs after sales reach the server (e.g. to reload stock).
 */
export function useTillQueue(onSynced?: () => void) {
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;

  const sync = useCallback(async (includeFailed = false) => {
    if (readQueue().length === 0) return;
    setSyncing(true);
    try {
      const result = await flushQueue({ includeFailed });
      if (result.synced.length) {
        toast.success(
          `${result.synced.length} offline sale${result.synced.length === 1 ? "" : "s"} synced`,
        );
        const stock = await listStockItems().catch(() => []);
        for (const sale of result.synced) {
          void sendOwnerAlert(saleAlertText(sale, lowStockAfterSale(sale, stock)));
        }
        onSyncedRef.current?.();
      }
      if (result.failed.length) {
        toast.error(
          `${result.failed.length} offline sale${result.failed.length === 1 ? "" : "s"} could not be saved. Check the list above the till.`,
        );
      }
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    setQueue(readQueue());
    setOnline(navigator.onLine);
    const offQueue = onQueueChange(() => setQueue(readQueue()));
    const goOnline = () => {
      setOnline(true);
      void sync();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    void sync();
    const timer = window.setInterval(() => {
      if (navigator.onLine && readQueue().some((item) => item.status === "pending")) void sync();
    }, 60_000);
    return () => {
      offQueue();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      window.clearInterval(timer);
    };
  }, [sync]);

  return {
    queue,
    online,
    syncing,
    retry: () => sync(true),
    discard: (id: string) => discardQueued(id),
  };
}
