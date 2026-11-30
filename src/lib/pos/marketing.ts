/**
 * New-arrivals messages for customers who opted in at checkout. Everything
 * here is pure so the page and the tests agree; nothing is sent automatically.
 */
import { stockLeft, type StockItem } from "./types";

export interface MarketingOrder {
  customerName: string;
  phone: string;
  total: number;
  status: string;
  createdAt: number;
  newArrivalsOptIn?: boolean;
}

export interface MarketingCustomer {
  key: string;
  name: string;
  phone: string;
  orders: number;
  spent: number;
  lastOrderAt: number;
}

export interface MarketingProduct {
  name: string;
  price: number;
  category: string;
  updatedAt: string;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => `$${(Number.isFinite(value) ? value : 0).toFixed(2)}`;

/** Cambodian phone as digits without the country code or leading zero. */
export function phoneKey(phone: string): string | null {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("855")) {
    digits = digits.slice(3);
    if (digits.startsWith("0")) digits = digits.slice(1);
  } else if (digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  return digits.length >= 6 ? digits : null;
}

/** International form for sms: and t.me links, or null when the number is too short. */
export function internationalPhone(phone: string): string | null {
  const key = phoneKey(phone);
  return key ? `+855${key}` : null;
}

/**
 * One row per phone that ticked "Tell me about new arrivals", newest first.
 * Opted-out numbers are dropped. Cancelled orders keep the consent but add
 * nothing to the order count or spend.
 */
export function buildMarketingCustomers(
  orders: MarketingOrder[],
  optOutKeys: Iterable<string> = [],
): MarketingCustomer[] {
  const excluded = new Set(optOutKeys);
  const byPhone = new Map<string, MarketingCustomer>();

  for (const order of orders) {
    if (order.newArrivalsOptIn === false) continue;
    const key = phoneKey(order.phone);
    if (!key || excluded.has(key)) continue;
    const counts = order.status !== "cancelled";
    const current = byPhone.get(key);
    if (!current) {
      byPhone.set(key, {
        key,
        name: order.customerName,
        phone: order.phone,
        orders: counts ? 1 : 0,
        spent: counts ? round2(order.total) : 0,
        lastOrderAt: order.createdAt,
      });
      continue;
    }
    if (order.createdAt >= current.lastOrderAt) {
      current.lastOrderAt = order.createdAt;
      if (order.customerName) current.name = order.customerName;
      if (order.phone) current.phone = order.phone;
    }
    if (counts) {
      current.orders += 1;
      current.spent = round2(current.spent + order.total);
    }
  }

  return [...byPhone.values()].sort((a, b) => b.lastOrderAt - a.lastOrderAt);
}

/** In-stock products, one row per name, newest first, cheapest price shown. */
export function newArrivalProducts(items: StockItem[], limit = 8): MarketingProduct[] {
  const byName = new Map<string, MarketingProduct>();
  for (const item of items) {
    if (item.archived || stockLeft(item) <= 0) continue;
    const current = byName.get(item.name);
    if (!current) {
      byName.set(item.name, {
        name: item.name,
        price: item.price,
        category: item.category,
        updatedAt: item.updatedAt,
      });
      continue;
    }
    current.price = Math.min(current.price, item.price);
    if (item.updatedAt > current.updatedAt) {
      current.updatedAt = item.updatedAt;
      current.category = item.category;
    }
  }
  return [...byName.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export function newArrivalsMessage(products: MarketingProduct[], shopUrl: string): string {
  const base = shopUrl.replace(/\/+$/, "");
  const list = products.length
    ? products.map((product) => `- ${product.name} - ${money(product.price)}`).join("\n")
    : "- New pieces are in the shop now.";
  return [
    "New at BillieGrace Closet:",
    list,
    "",
    `See photos and sizes: ${base}/shop`,
    "Reply STOP if you would rather not get these messages.",
  ].join("\n");
}

export function marketingSmsLink(phone: string, text: string): string | null {
  const number = internationalPhone(phone);
  return number ? `sms:${number}?&body=${encodeURIComponent(text)}` : null;
}

export function marketingTelegramLink(phone: string): string | null {
  const number = internationalPhone(phone);
  return number ? `https://t.me/${number}` : null;
}
