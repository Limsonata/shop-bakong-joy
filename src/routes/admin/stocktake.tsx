import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCheck, RefreshCw, ScanLine, Search } from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
  cancelStocktake,
  finaliseStocktake,
  listStocktakeLines,
  listStocktakes,
  saveCount,
  startStocktake,
  type Stocktake,
  type StocktakeLine,
} from "@/lib/pos/stocktake";
import { listStockItems } from "@/lib/pos/store";
import { round2, stockLabel, stockLeft, type StockItem } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/stocktake")({
  head: () => ({ meta: [{ title: "Stocktake - Admin" }] }),
  component: StocktakePage,
});

const ALL = "__all";
type View = "all" | "todo" | "diff";

function StocktakePage() {
  const [takes, setTakes] = useState<Stocktake[]>([]);
  const [items, setItems] = useState<StockItem[]>([]);
  const [lines, setLines] = useState<Map<string, StocktakeLine>>(new Map());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [newCategory, setNewCategory] = useState(ALL);
  const [newNote, setNewNote] = useState("");

  const [scan, setScan] = useState("");
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>("all");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [reviewOpen, setReviewOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  const draft = takes.find((take) => take.status === "draft") ?? null;

  const load = async () => {
    setLoading(true);
    try {
      const [nextTakes, nextItems] = await Promise.all([listStocktakes(), listStockItems(false)]);
      setTakes(nextTakes);
      setItems(nextItems);
      const open = nextTakes.find((take) => take.status === "draft");
      const nextLines = open ? await listStocktakeLines(open.id) : [];
      setLines(new Map(nextLines.map((line) => [line.stockItemId, line])));
      setDrafts({});
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load stocktakes");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const categories = useMemo(
    () => Array.from(new Set(items.map((item) => item.category))).sort(),
    [items],
  );

  /** Items this count covers: one category, or everything. */
  const scope = useMemo(
    () => items.filter((item) => !draft?.category || item.category === draft.category),
    [items, draft],
  );

  const diffOf = (item: StockItem) => {
    const line = lines.get(item.id);
    return line ? line.counted - line.expected : 0;
  };

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return scope.filter((item) => {
      const line = lines.get(item.id);
      if (view === "todo" && line) return false;
      if (view === "diff" && (!line || line.counted === line.expected)) return false;
      if (!term) return true;
      return [item.sku, item.name, item.size, item.color].join(" ").toLowerCase().includes(term);
    });
  }, [scope, lines, search, view]);

  const progress = useMemo(() => {
    const diff = (item: StockItem) => {
      const line = lines.get(item.id);
      return line ? line.counted - line.expected : 0;
    };
    const counted = scope.filter((item) => lines.has(item.id));
    const changed = counted.filter((item) => diff(item) !== 0);
    return {
      total: scope.length,
      counted: counted.length,
      changed,
      units: changed.reduce((sum, item) => sum + diff(item), 0),
      value: round2(changed.reduce((sum, item) => sum + diff(item) * item.cost, 0)),
    };
  }, [scope, lines]);

  const start = async () => {
    setBusy(true);
    try {
      await startStocktake({ category: newCategory === ALL ? null : newCategory, note: newNote });
      setNewNote("");
      toast.success("Stocktake started. Count the shelf, then press Finish.");
      await load();
      setTimeout(() => scanRef.current?.focus(), 50);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not start the stocktake");
    } finally {
      setBusy(false);
    }
  };

  const storeLine = (itemId: string, line: StocktakeLine | null) =>
    setLines((current) => {
      const next = new Map(current);
      if (line) next.set(itemId, line);
      else next.delete(itemId);
      return next;
    });

  const submitScan = async () => {
    if (!draft) return;
    const code = scan.trim().toLowerCase();
    if (!code) return;
    const item = items.find((candidate) => candidate.sku.toLowerCase() === code);
    setScan("");
    if (!item) return toast.error(`No item with SKU ${scan.trim()}`);
    if (draft.category && item.category !== draft.category) {
      return toast.error(`${item.sku} is in ${item.category}, not ${draft.category}`);
    }
    try {
      const line = await saveCount(draft.id, item.id, 1, true);
      storeLine(item.id, line);
      toast.success(`${stockLabel(item)}: ${line?.counted ?? 0} counted`, { duration: 1500 });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the count");
    }
  };

  const commitTyped = async (item: StockItem) => {
    if (!draft) return;
    const typed = drafts[item.id];
    if (typed === undefined) return;
    const text = typed.trim();
    const counted = text === "" ? null : Number(text);
    if (counted !== null && (!Number.isInteger(counted) || counted < 0)) {
      return toast.error("Enter a whole number, 0 or more");
    }
    const current = lines.get(item.id);
    if ((current?.counted ?? null) === counted) {
      setDrafts(({ [item.id]: _, ...rest }) => rest);
      return;
    }
    try {
      const line = await saveCount(draft.id, item.id, counted);
      storeLine(item.id, line);
      setDrafts(({ [item.id]: _, ...rest }) => rest);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the count");
    }
  };

  const finish = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const done = await finaliseStocktake(draft.id);
      toast.success(
        done.itemsChanged
          ? `Stock updated: ${done.itemsChanged} item${done.itemsChanged === 1 ? "" : "s"} changed (${done.unitsDiff > 0 ? "+" : ""}${done.unitsDiff} units)`
          : "Count matches the system. Nothing changed.",
      );
      setReviewOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not finish the stocktake");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!draft) return;
    try {
      await cancelStocktake(draft.id);
      toast.success("Stocktake cancelled. Stock was not changed.");
      setCancelOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not cancel");
    }
  };

  const history = takes.filter((take) => take.status !== "draft");

  return (
    <AdminShell
      title="Stocktake"
      description="Count the shelf, check the differences, then update stock in one go."
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      }
    >
      {loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : draft ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StatCard
              label="Counted"
              value={`${progress.counted} / ${progress.total}`}
              hint={draft.category ?? "Whole shop"}
              icon={ClipboardCheck}
            />
            <StatCard
              label="Differences"
              value={String(progress.changed.length)}
              hint={`${progress.units > 0 ? "+" : ""}${progress.units} units`}
              tone={progress.changed.length ? "warn" : "default"}
            />
            <StatCard
              label="Value of differences"
              value={formatPrice(progress.value)}
              hint="At cost. Negative = missing"
              tone={progress.value < 0 ? "bad" : "default"}
            />
          </div>

          <Card className="mt-6">
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
              <div>
                <CardTitle className="text-base">
                  Count <span className="font-mono">{draft.code}</span>
                </CardTitle>
                <CardDescription>
                  Scan each piece, or type the number on the shelf. Items you don't count are not
                  changed. Sales during the count are fine.
                </CardDescription>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setCancelOpen(true)}>
                  Cancel count
                </Button>
                <Button
                  size="sm"
                  onClick={() => setReviewOpen(true)}
                  disabled={progress.counted === 0}
                >
                  Finish…
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitScan();
                }}
              >
                <div className="relative flex-1">
                  <ScanLine className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    ref={scanRef}
                    className="pl-8"
                    placeholder="Scan or type a SKU, then Enter (+1)"
                    value={scan}
                    onChange={(event) => setScan(event.target.value)}
                    autoFocus
                  />
                </div>
                <Button type="submit" variant="outline">
                  +1
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-[200px] flex-1">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    className="pl-8"
                    placeholder="Find an item"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <Select value={view} onValueChange={(value) => setView(value as View)}>
                  <SelectTrigger className="w-[170px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All items</SelectItem>
                    <SelectItem value="todo">Not counted yet</SelectItem>
                    <SelectItem value="diff">Differences</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {visible.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No items here.</p>
              ) : (
                <ul className="divide-y">
                  {visible.map((item) => {
                    const line = lines.get(item.id);
                    const diff = diffOf(item);
                    const system = line ? line.expected : stockLeft(item);
                    return (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{stockLabel(item)}</p>
                          <p className="text-xs text-muted-foreground">
                            <span className="font-mono">{item.sku}</span> · system {system}
                          </p>
                        </div>
                        {line ? (
                          <Badge
                            variant="outline"
                            className={
                              diff === 0
                                ? "border-emerald-200 text-emerald-700"
                                : diff < 0
                                  ? "border-red-200 text-red-700"
                                  : "border-sky-200 text-sky-700"
                            }
                          >
                            {diff === 0 ? "matches" : `${diff > 0 ? "+" : ""}${diff}`}
                          </Badge>
                        ) : null}
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          aria-label={`Counted ${stockLabel(item)}`}
                          placeholder="–"
                          className="h-8 w-[80px] text-right"
                          value={drafts[item.id] ?? (line ? String(line.counted) : "")}
                          onChange={(event) =>
                            setDrafts((current) => ({ ...current, [item.id]: event.target.value }))
                          }
                          onBlur={() => void commitTyped(item)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                          }}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Start a stocktake</CardTitle>
            <CardDescription>
              Count one category at a time or the whole shop. Several phones can count the same
              stocktake at once.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1.5">
              <Label>What to count</Label>
              <Select value={newCategory} onValueChange={setNewCategory}>
                <SelectTrigger className="w-[200px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Whole shop</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category} value={category}>
                      {category}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-[200px] flex-1 gap-1.5">
              <Label htmlFor="take-note">Note (optional)</Label>
              <Input
                id="take-note"
                value={newNote}
                onChange={(event) => setNewNote(event.target.value)}
                placeholder="e.g. End of month count"
              />
            </div>
            <Button onClick={() => void start()} disabled={busy}>
              <ClipboardCheck className="mr-2 h-4 w-4" />
              Start counting
            </Button>
          </CardContent>
        </Card>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Past stocktakes</CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">None yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {history.map((take) => (
                <li
                  key={take.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <p>
                      <span className="font-mono text-xs">{take.code}</span> ·{" "}
                      {take.category ?? "Whole shop"}
                      {take.status === "cancelled" ? (
                        <Badge variant="outline" className="ml-2 text-muted-foreground">
                          cancelled
                        </Badge>
                      ) : null}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {(take.finalisedAt ?? take.createdAt).slice(0, 10)}
                      {take.note ? ` · ${take.note}` : ""}
                    </p>
                  </div>
                  {take.status === "finalised" ? (
                    <div className="text-right text-xs">
                      <p>
                        {take.itemsCounted} counted · {take.itemsChanged} changed
                      </p>
                      <p className={take.valueDiff < 0 ? "text-red-600" : "text-muted-foreground"}>
                        {take.unitsDiff > 0 ? "+" : ""}
                        {take.unitsDiff} units · {formatPrice(take.valueDiff)}
                      </p>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Update stock?</DialogTitle>
            <DialogDescription>
              {progress.counted} item{progress.counted === 1 ? "" : "s"} counted.{" "}
              {progress.changed.length
                ? `${progress.changed.length} will change (${progress.units > 0 ? "+" : ""}${progress.units} units, ${formatPrice(progress.value)} at cost).`
                : "Everything counted matches the system."}{" "}
              {progress.total - progress.counted > 0
                ? `${progress.total - progress.counted} not counted stay as they are.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {progress.changed.length ? (
            <ul className="divide-y rounded-md border text-sm">
              {progress.changed.map((item) => {
                const line = lines.get(item.id);
                const diff = diffOf(item);
                return (
                  <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span className="min-w-0 truncate">{stockLabel(item)}</span>
                    <span className="whitespace-nowrap tabular-nums">
                      {line?.expected} → {line?.counted}{" "}
                      <span className={diff < 0 ? "text-red-600" : "text-sky-700"}>
                        ({diff > 0 ? "+" : ""}
                        {diff})
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReviewOpen(false)} disabled={busy}>
              Keep counting
            </Button>
            <Button onClick={() => void finish()} disabled={busy}>
              {busy ? "Updating…" : "Update stock"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this count?</AlertDialogTitle>
            <AlertDialogDescription>
              The numbers counted so far are thrown away. Stock is not changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => void cancel()}>Cancel count</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminShell>
  );
}
