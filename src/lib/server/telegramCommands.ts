// Server-only: text commands for the admin Telegram chats (/today, /check,
// /stock …). Called from the webhook after it has checked the secret header
// and that the chat is in TELEGRAM_ADMIN_CHAT_ID.
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildDailySummary, loadOpenWork, sendBackup } from "./dailySummary";
import { cashUpLines, getCashUp, reconciliationLines, runReconciliation } from "./reconciliation";
import { createServiceClient, shopToday, shopYesterday } from "./supabaseAdmin";
import { escapeHtml, getAdminChatIds, telegramApi } from "./telegram";

const money = (value: number) => `$${Number(value).toFixed(2)}`;

/** Shown in Telegram's "/" menu (setMyCommands) and by /help. */
export const BOT_COMMANDS: Array<{ command: string; description: string }> = [
  { command: "today", description: "Today's sales, cash and checks so far" },
  { command: "yesterday", description: "Yesterday's summary" },
  { command: "check", description: "Do sales, cash book, stock and orders agree?" },
  { command: "stock", description: "Stock left, e.g. /stock linen dress" },
  { command: "low", description: "Low and sold-out stock" },
  { command: "owed", description: "Customers who still owe money" },
  { command: "send", description: "Deliveries not sent and online orders to pack" },
  { command: "backup", description: "Send a backup file now" },
  { command: "id", description: "Show this chat's ID" },
  { command: "help", description: "List the commands" },
];

export type ParsedCommand = { name: string; args: string; botName: string | null };

/** "/stock@MyBot linen dress" → { name: "stock", args: "linen dress", botName: "MyBot" }. */
export function parseCommand(text: string): ParsedCommand | null {
  const match = /^\/([a-z_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: (match[3] ?? "").trim(), botName: match[2] ?? null };
}

/** Keep only characters that are safe inside a PostgREST or() / ilike filter. */
export function stockSearchTerm(value: string): string {
  return value
    .replace(/[^\p{L}\p{M}\p{N}\s\-_.]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

function helpText(): string {
  return [
    "<b>BillieGrace bot</b>",
    ...BOT_COMMANDS.map((c) => `/${c.command} · ${escapeHtml(c.description)}`),
    "",
    "Buttons under order alerts still update the orders.",
  ].join("\n");
}

async function checkText(supabase: SupabaseClient): Promise<string> {
  const today = shopToday();
  const [result, cashToday, cashYesterday] = await Promise.all([
    runReconciliation(supabase),
    getCashUp(supabase, today).catch(() => null),
    getCashUp(supabase, shopYesterday(today)).catch(() => null),
  ]);
  return [
    `🔎 <b>Checks · ${escapeHtml(today)}</b>`,
    "",
    ...reconciliationLines(result, 8),
    "",
    `Yesterday · ${cashUpLines(cashYesterday).join(" ")}`,
    `Today · ${cashUpLines(cashToday).join(" ")}`,
  ].join("\n");
}

type StockRow = {
  id: string;
  sku: string;
  name: string;
  size: string;
  color: string;
  price: number;
  stock_in: number;
  sold: number;
};

async function stockText(supabase: SupabaseClient, args: string): Promise<string> {
  const term = stockSearchTerm(args);
  if (!term) return "Type what to look for, e.g. <code>/stock linen dress</code> or a SKU.";
  const words = term.split(" ").slice(0, 4);
  let query = supabase
    .from("stock_items")
    .select("id, sku, name, size, color, price, stock_in, sold")
    .eq("archived", false);
  // Every word must match the name or the SKU.
  for (const word of words) query = query.or(`name.ilike.*${word}*,sku.ilike.*${word}*`);
  const { data, error } = await query.order("name").order("sku").limit(31);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as StockRow[];
  if (!rows.length) return `Nothing in stock matches “${escapeHtml(term)}”.`;
  const lines = rows.slice(0, 30).map((row) => {
    const left = row.stock_in - row.sold;
    const variant = [row.size, row.color].filter((v) => v && v !== "One size").join(" ");
    return `• ${escapeHtml(row.name)}${variant ? ` (${escapeHtml(variant)})` : ""} · <code>${escapeHtml(row.sku)}</code> · ${money(row.price)} · ${left <= 0 ? "<b>SOLD OUT</b>" : `${left} left`}`;
  });
  return [
    `📦 <b>Stock · “${escapeHtml(term)}”</b>`,
    ...lines,
    rows.length > 30 ? "…more found. Add another word to narrow it down." : null,
  ]
    .filter(Boolean)
    .join("\n");
}

async function lowText(supabase: SupabaseClient): Promise<string> {
  const { low } = await loadOpenWork(supabase);
  if (!low.length) return "✅ Nothing is low on stock.";
  return [
    `⚠️ <b>Low stock:</b> ${low.length}`,
    ...low
      .slice(0, 30)
      .map(
        (p) =>
          `• ${escapeHtml(p.name)} — ${p.left <= 0 ? "SOLD OUT" : `${p.left} left`}` +
          (p.soldOutVariants.length && p.left > 0
            ? ` (out: ${escapeHtml(p.soldOutVariants.join(", "))})`
            : ""),
      ),
    low.length > 30 ? `…and ${low.length - 30} more` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

async function owedText(supabase: SupabaseClient): Promise<string> {
  const { owing, owed, withCourier, courierCash } = await loadOpenWork(supabase);
  const courierLine = withCourier.length
    ? `🚚 <b>With couriers:</b> ${money(courierCash)} from ${withCourier.length} COD deliver${withCourier.length === 1 ? "y" : "ies"} (Admin → COD)`
    : null;
  if (!owing.length) return ["✅ No customer owes money.", courierLine].filter(Boolean).join("\n");
  return [
    `💸 <b>Owed:</b> ${money(owed)} by ${owing.length} sale${owing.length === 1 ? "" : "s"}`,
    ...owing.slice(0, 25).map((sale) => {
      const balance = Number(sale.total) - Number(sale.paid);
      return `• ${escapeHtml(sale.code)} ${escapeHtml(sale.customer_name)} · ${money(balance)} of ${money(Number(sale.total))} · ${escapeHtml(sale.sold_at)}`;
    }),
    owing.length > 25 ? `…and ${owing.length - 25} more (Admin → Sales → Owing)` : null,
    courierLine,
  ]
    .filter(Boolean)
    .join("\n");
}

async function sendText(supabase: SupabaseClient): Promise<string> {
  const [{ toSend }, orders] = await Promise.all([
    loadOpenWork(supabase),
    supabase
      .from("orders")
      .select("id, bakong_reference, customer_name, total, created_at")
      .eq("status", "paid")
      .order("created_at")
      .limit(25),
  ]);
  if (orders.error) throw new Error(orders.error.message);
  const paid = (orders.data ?? []) as Array<{
    id: string;
    bakong_reference: string | null;
    customer_name: string;
    total: number;
  }>;
  if (!toSend.length && !paid.length) return "✅ Nothing waiting to be packed or sent.";
  return [
    paid.length ? `📦 <b>Paid online orders to pack:</b> ${paid.length}` : null,
    ...paid.map(
      (o) =>
        `• ${escapeHtml(o.bakong_reference ?? o.id.slice(0, 8))} ${escapeHtml(o.customer_name)} · ${money(Number(o.total))}`,
    ),
    paid.length && toSend.length ? "" : null,
    toSend.length ? `🚚 <b>Deliveries not sent:</b> ${toSend.length}` : null,
    ...toSend
      .slice(0, 25)
      .map(
        (sale) =>
          `• ${escapeHtml(sale.code)} ${escapeHtml(sale.customer_name)} · ${escapeHtml(sale.sold_at)}`,
      ),
    toSend.length > 25 ? `…and ${toSend.length - 25} more` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

async function backupText(supabase: SupabaseClient): Promise<string> {
  const result = await sendBackup(supabase, shopToday());
  if (result.telegram && result.stored) return "✅ Backup sent and saved in storage.";
  if (result.telegram)
    return `Backup sent, but not saved in storage: ${escapeHtml(result.error ?? "unknown error")}`;
  return `❗ Backup failed: ${escapeHtml(result.error ?? "Telegram did not accept the file")}`;
}

/** The HTML reply for a command, or null when the command isn't ours. */
export async function runCommand(
  supabase: SupabaseClient,
  command: ParsedCommand,
): Promise<string | null> {
  switch (command.name) {
    case "start":
    case "help":
      return helpText();
    case "today":
      return buildDailySummary(supabase, shopToday());
    case "yesterday":
      return buildDailySummary(supabase, shopYesterday());
    case "check":
      return checkText(supabase);
    case "stock":
      return stockText(supabase, command.args);
    case "low":
      return lowText(supabase);
    case "owed":
      return owedText(supabase);
    case "send":
      return sendText(supabase);
    case "backup":
      return backupText(supabase);
    default:
      return null;
  }
}

export type CommandMessage = {
  message_id: number;
  text?: string;
  chat: { id: number; type?: string };
  from?: { id: number; is_bot?: boolean };
};

/** Cached bot username, to ignore "/help@SomeOtherBot" in groups. */
let botUsername: string | null | undefined;

const SLOW_COMMANDS = new Set(["today", "yesterday", "check", "backup"]);

/** Answer a "/command" message. The webhook has already checked the secret header. */
export async function handleCommandMessage(message: CommandMessage): Promise<void> {
  const command = parseCommand(message.text ?? "");
  if (!command || message.from?.is_bot || !message.chat) return;

  if (command.botName) {
    if (botUsername === undefined) {
      const me = await telegramApi<{ username?: string }>("getMe", {});
      botUsername = me.result?.username ?? null;
    }
    if (botUsername && command.botName.toLowerCase() !== botUsername.toLowerCase()) return;
  }

  const reply = (text: string) =>
    telegramApi("sendMessage", {
      chat_id: message.chat.id,
      reply_to_message_id: message.message_id,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text: text.slice(0, 4000),
    });

  const chatId = String(message.chat.id);
  if (!getAdminChatIds().includes(chatId)) {
    // Strangers only get the setup hint, and only for /start, /help and /id.
    if (["start", "help", "id"].includes(command.name)) {
      await reply(
        `This chat is not connected to the shop. Chat ID: <code>${escapeHtml(chatId)}</code>\n` +
          "To connect it, add this ID to TELEGRAM_ADMIN_CHAT_ID and redeploy.",
      );
    }
    return;
  }

  try {
    if (SLOW_COMMANDS.has(command.name)) {
      await telegramApi("sendChatAction", { chat_id: message.chat.id, action: "typing" });
    }
    const text =
      command.name === "id"
        ? `Chat ID: <code>${escapeHtml(chatId)}</code> (connected ✅)`
        : await runCommand(createServiceClient(), command);
    await reply(text ?? `Unknown command /${escapeHtml(command.name)}. Send /help for the list.`);
  } catch (error) {
    console.error("[Telegram command]", command.name, error);
    const { reportServerError } = await import("./monitoring");
    await reportServerError(error, { area: "telegram-command", extra: { command: command.name } });
    const reason = error instanceof Error ? error.message : String(error);
    await reply(`❗ /${escapeHtml(command.name)} failed: ${escapeHtml(reason.slice(0, 300))}`);
  }
}
