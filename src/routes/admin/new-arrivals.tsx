import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Megaphone,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  UserMinus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatPrice } from "@/lib/format";
import { allPages, cloud, cloudFail, PHASE6_MIGRATION } from "@/lib/pos/cloud";
import {
  buildMarketingCustomers,
  marketingSmsLink,
  marketingTelegramLink,
  newArrivalProducts,
  newArrivalsMessage,
  type MarketingCustomer,
  type MarketingOrder,
} from "@/lib/pos/marketing";
import { listStockItems } from "@/lib/pos/store";
import type { StockItem } from "@/lib/pos/types";

export const Route = createFileRoute("/admin/new-arrivals")({
  head: () => ({ meta: [{ title: "New arrivals - Admin" }] }),
  component: NewArrivalsPage,
});

const SENT_KEY = "bg-new-arrivals-sent";

interface OrderRow {
  customer_name: string;
  phone: string;
  total: number | string;
  status: string;
  created_at: string;
  new_arrivals_opt_in: boolean;
}

interface OptOutRow {
  phone_key: string;
  created_at: string;
}

function readSent(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SENT_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSent(sent: Record<string, string>) {
  try {
    window.localStorage.setItem(SENT_KEY, JSON.stringify(sent));
  } catch {
    // private mode, nothing to do
  }
}

const dateLabel = (value: number) =>
  new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function NewArrivalsPage() {
  const [orders, setOrders] = useState<MarketingOrder[]>([]);
  const [optOuts, setOptOuts] = useState<OptOutRow[]>([]);
  const [items, setItems] = useState<StockItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationError, setMigrationError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [customMessage, setCustomMessage] = useState<string | null>(null);
  const [sent, setSent] = useState<Record<string, string>>({});
  const [unsentOnly, setUnsentOnly] = useState(false);
  const initialised = useRef(false);

  const shopUrl =
    (import.meta.env.VITE_SITE_URL as string | undefined)?.replace(/\/+$/, "") ||
    (typeof window !== "undefined" ? window.location.origin : "");

  const load = async () => {
    setLoading(true);
    try {
      const [orderRows, optOutRows, stockItems] = await Promise.all([
        allPages<OrderRow>(
          "Could not load the new-arrivals opt-ins",
          (from, to) =>
            cloud()
              .from("orders")
              .select("customer_name,phone,total,status,created_at,new_arrivals_opt_in")
              .eq("new_arrivals_opt_in", true)
              .order("created_at", { ascending: false })
              .range(from, to),
          20_000,
          PHASE6_MIGRATION,
        ),
        cloud()
          .from("marketing_opt_outs")
          .select("phone_key,created_at")
          .order("created_at", { ascending: false }),
        listStockItems(false),
      ]);
      if (optOutRows.error) {
        cloudFail("Could not load the opt-out list", optOutRows.error, PHASE6_MIGRATION);
      }
      setOrders(
        orderRows.map((row) => ({
          customerName: row.customer_name,
          phone: row.phone,
          total: Number(row.total),
          status: row.status,
          createdAt: new Date(row.created_at).getTime(),
          newArrivalsOptIn: row.new_arrivals_opt_in,
        })),
      );
      setOptOuts((optOutRows.data ?? []) as OptOutRow[]);
      setItems(stockItems);
      setMigrationError(null);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not load the new-arrivals list";
      setMigrationError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSent(readSent());
    void load();
  }, []);

  const optOutKeys = useMemo(() => optOuts.map((row) => row.phone_key), [optOuts]);
  const customers = useMemo(
    () => buildMarketingCustomers(orders, optOutKeys),
    [orders, optOutKeys],
  );
  const products = useMemo(() => newArrivalProducts(items), [items]);

  useEffect(() => {
    if (initialised.current || products.length === 0) return;
    initialised.current = true;
    setSelected(products.slice(0, 4).map((product) => product.name));
  }, [products]);

  const chosen = useMemo(
    () => products.filter((product) => selected.includes(product.name)),
    [products, selected],
  );
  const message = useMemo(
    () => customMessage ?? newArrivalsMessage(chosen, shopUrl),
    [customMessage, chosen, shopUrl],
  );

  const visible = unsentOnly ? customers.filter((customer) => !sent[customer.key]) : customers;
  const sentCount = customers.filter((customer) => sent[customer.key]).length;

  const toggleProduct = (name: string) => {
    setSelected((current) =>
      current.includes(name) ? current.filter((value) => value !== name) : [...current, name],
    );
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
      return true;
    } catch {
      toast.error("Could not copy on this browser");
      return false;
    }
  };

  const openTelegram = async (customer: MarketingCustomer) => {
    const link = marketingTelegramLink(customer.phone);
    if (!link) {
      toast.error("This phone number is not usable for Telegram");
      return;
    }
    await copyText(message, "Message");
    window.open(link, "_blank", "noopener");
    toast.success("Message copied. Paste it in the Telegram chat.");
  };

  const toggleSent = (key: string) => {
    setSent((current) => {
      const next = { ...current };
      if (next[key]) delete next[key];
      else next[key] = new Date().toISOString();
      writeSent(next);
      return next;
    });
  };

  const optOut = async (customer: MarketingCustomer) => {
    if (
      !window.confirm(
        `Stop all new-arrivals messages to ${customer.name || customer.phone}? You can undo this on this page.`,
      )
    ) {
      return;
    }
    try {
      const { error } = await cloud()
        .from("marketing_opt_outs")
        .insert({ phone_key: customer.key });
      if (error && error.code !== "23505") {
        cloudFail("Could not save the opt-out", error, PHASE6_MIGRATION);
      }
      toast.success(`${customer.name || customer.phone} will not be messaged again`);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the opt-out");
    }
  };

  const restore = async (key: string) => {
    try {
      const { error } = await cloud().from("marketing_opt_outs").delete().eq("phone_key", key);
      if (error) cloudFail("Could not remove the opt-out", error, PHASE6_MIGRATION);
      toast.success("Opt-out removed");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove the opt-out");
    }
  };

  return (
    <AdminShell
      title="New arrivals"
      description="Message the customers who ticked “Tell me about new arrivals” at checkout. Nothing is sent automatically."
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      }
    >
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Customers to message"
            value={String(customers.length)}
            icon={Users}
            hint="Opted in at checkout"
          />
          <StatCard
            label="Marked sent"
            value={String(sentCount)}
            icon={Check}
            hint="Saved on this device"
          />
          <StatCard
            label="Picked products"
            value={String(chosen.length)}
            icon={Megaphone}
            hint="In the message below"
          />
          <StatCard
            label="Opted out"
            value={String(optOuts.length)}
            icon={UserMinus}
            tone={optOuts.length > 0 ? "warn" : "default"}
          />
        </div>

        {migrationError ? (
          <Card className="border-amber-300 bg-amber-50">
            <CardContent className="pt-6 text-sm text-amber-900">{migrationError}</CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Write the message</CardTitle>
            <CardDescription>
              Pick the pieces to mention. The text is ready to send; you can edit it before you
              start.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {products.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No stock with pieces left. Add stock first, then come back.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {products.map((product) => {
                  const active = selected.includes(product.name);
                  return (
                    <button
                      key={product.name}
                      type="button"
                      onClick={() => toggleProduct(product.name)}
                      aria-pressed={active}
                      className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "bg-background hover:border-primary/40"
                      }`}
                    >
                      {product.name} · {formatPrice(product.price)}
                    </button>
                  );
                })}
              </div>
            )}

            <Textarea
              value={message}
              onChange={(event) => setCustomMessage(event.target.value)}
              rows={8}
              className="font-mono text-sm"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {message.length} characters. SMS apps split long messages; Telegram has no limit.
              </span>
              <div className="flex gap-2">
                {customMessage !== null ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setCustomMessage(null)}
                  >
                    <RotateCcw className="mr-1 h-4 w-4" /> Reset text
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copyText(message, "Message")}
                >
                  <Copy className="mr-1 h-4 w-4" /> Copy text
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">Send one by one</CardTitle>
              <CardDescription>
                SMS opens your messages app, Telegram copies the text and opens the chat. Mark each
                customer as sent when you are done.
              </CardDescription>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={unsentOnly} onCheckedChange={setUnsentOnly} />
              Only not-yet-sent
            </label>
          </CardHeader>
          <CardContent className="space-y-3">
            {loading ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Loading customers…</p>
            ) : customers.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No one has opted in yet. The tick box is on the checkout page, under the phone
                number.
              </p>
            ) : visible.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Everyone has been marked as sent. Well done.
              </p>
            ) : (
              visible.map((customer) => {
                const sms = marketingSmsLink(customer.phone, message);
                const sentAt = sent[customer.key];
                return (
                  <div
                    key={customer.key}
                    className="flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium">{customer.name || "Customer"}</p>
                        {sentAt ? (
                          <Badge variant="secondary">Sent {dateLabel(Date.parse(sentAt))}</Badge>
                        ) : null}
                      </div>
                      <p className="text-sm text-muted-foreground">{customer.phone}</p>
                      <p className="text-xs text-muted-foreground">
                        {customer.orders} order{customer.orders === 1 ? "" : "s"} ·{" "}
                        {formatPrice(customer.spent)} · last {dateLabel(customer.lastOrderAt)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {sms ? (
                        <Button variant="outline" size="sm" asChild>
                          <a href={sms} title="Open SMS with the message filled in">
                            <MessageSquare className="mr-1 h-4 w-4" /> SMS
                          </a>
                        </Button>
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void openTelegram(customer)}
                        title="Copy the message and open Telegram"
                      >
                        <Send className="mr-1 h-4 w-4" /> Telegram
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void copyText(message, "Message")}
                        title="Copy the message"
                      >
                        <Copy className="h-4 w-4" />
                        <span className="sr-only">Copy message</span>
                      </Button>
                      <Button
                        variant={sentAt ? "secondary" : "default"}
                        size="sm"
                        onClick={() => toggleSent(customer.key)}
                        title={sentAt ? "Undo the sent mark" : "Mark this customer as sent"}
                      >
                        <Check className="mr-1 h-4 w-4" />
                        {sentAt ? "Sent" : "Mark sent"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-red-600 hover:text-red-700"
                        onClick={() => void optOut(customer)}
                        title="Stop messaging this customer"
                      >
                        <UserMinus className="h-4 w-4" />
                        <span className="sr-only">Opt out</span>
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {optOuts.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Opted out</CardTitle>
              <CardDescription>
                These numbers are never shown above, even if they opted in on an older order.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {optOuts.map((row) => (
                <div
                  key={row.phone_key}
                  className="flex items-center gap-2 rounded-full border px-3 py-1 text-sm"
                >
                  <span className="font-mono">+855 {row.phone_key}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => void restore(row.phone_key)}
                  >
                    Undo
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        ) : null}

        <p className="text-xs text-muted-foreground">
          Only message customers who ticked the box. Include the shop link and the STOP line, and
          remove anyone who asks you to stop. The sent marks are saved on this device only.
        </p>
      </div>
    </AdminShell>
  );
}
