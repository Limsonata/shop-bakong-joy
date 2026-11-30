import { describe, expect, it } from "vitest";
import {
  buildMarketingCustomers,
  internationalPhone,
  marketingSmsLink,
  marketingTelegramLink,
  newArrivalProducts,
  newArrivalsMessage,
  phoneKey,
  type MarketingOrder,
} from "./marketing";
import type { StockItem } from "./types";

const item = (overrides: Partial<StockItem>): StockItem => ({
  id: "item",
  sku: "SKU1",
  name: "Linen dress",
  category: "Dress",
  size: "M",
  color: "Cream",
  cost: 5,
  price: 24,
  stockIn: 4,
  sold: 1,
  lowStockAt: 1,
  archived: false,
  note: "",
  updatedAt: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

const order = (overrides: Partial<MarketingOrder>): MarketingOrder => ({
  customerName: "Sokha",
  phone: "012 345 678",
  total: 20,
  status: "done",
  createdAt: 1_000,
  newArrivalsOptIn: true,
  ...overrides,
});

describe("phoneKey", () => {
  it("matches the same number written in different ways", () => {
    expect(phoneKey("012 345 678")).toBe("12345678");
    expect(phoneKey("+855 12 345 678")).toBe("12345678");
    expect(phoneKey("855012345678")).toBe("12345678");
    expect(phoneKey("0012345678")).toBe("12345678");
  });

  it("rejects numbers that are too short", () => {
    expect(phoneKey("123")).toBeNull();
    expect(phoneKey("")).toBeNull();
  });
});

describe("buildMarketingCustomers", () => {
  it("merges orders from the same phone and keeps the newest name", () => {
    const customers = buildMarketingCustomers([
      order({ customerName: "Old name", createdAt: 1_000, total: 20 }),
      order({ customerName: "Sokha New", phone: "+85512345678", createdAt: 2_000, total: 15.5 }),
    ]);
    expect(customers).toHaveLength(1);
    expect(customers[0]).toMatchObject({
      key: "12345678",
      name: "Sokha New",
      orders: 2,
      spent: 35.5,
      lastOrderAt: 2_000,
    });
  });

  it("keeps the opt-in from a cancelled order but adds no spend", () => {
    const customers = buildMarketingCustomers([
      order({ status: "cancelled", total: 20, createdAt: 5_000 }),
    ]);
    expect(customers[0]).toMatchObject({ orders: 0, spent: 0, lastOrderAt: 5_000 });
  });

  it("drops opted-out numbers and orders without consent", () => {
    const customers = buildMarketingCustomers(
      [order({ phone: "012 111 111" }), order({ phone: "012 222 222", newArrivalsOptIn: false })],
      ["12111111"],
    );
    expect(customers).toEqual([]);
  });
});

describe("newArrivalProducts", () => {
  it("groups sizes, takes the cheapest price and skips sold-out rows", () => {
    const products = newArrivalProducts([
      item({ id: "a", name: "Dress", price: 30, updatedAt: "2026-11-01T00:00:00.000Z" }),
      item({ id: "b", name: "Dress", price: 24, updatedAt: "2026-11-02T00:00:00.000Z" }),
      item({ id: "c", name: "Top", price: 10, updatedAt: "2026-11-03T00:00:00.000Z" }),
      item({ id: "d", name: "Gone", price: 10, stockIn: 1, sold: 1 }),
      item({ id: "e", name: "Archived", archived: true }),
    ]);
    expect(products.map((product) => [product.name, product.price])).toEqual([
      ["Top", 10],
      ["Dress", 24],
    ]);
  });
});

describe("new arrivals message", () => {
  it("lists products, the shop link and the STOP line", () => {
    const text = newArrivalsMessage(
      [{ name: "Linen dress", price: 24, category: "Dress", updatedAt: "" }],
      "https://billie.example/",
    );
    expect(text).toContain("- Linen dress - $24.00");
    expect(text).toContain("https://billie.example/shop");
    expect(text).toContain("Reply STOP");
  });

  it("still gives a link when no product is picked", () => {
    const text = newArrivalsMessage([], "https://billie.example");
    expect(text).toContain("New pieces are in the shop now");
    expect(text).toContain("https://billie.example/shop");
  });

  it("builds SMS and Telegram links", () => {
    expect(internationalPhone("012 345 678")).toBe("+85512345678");
    expect(marketingSmsLink("012 345 678", "Hi there")).toBe(
      `sms:+85512345678?&body=${encodeURIComponent("Hi there")}`,
    );
    expect(marketingTelegramLink("012 345 678")).toBe("https://t.me/+85512345678");
  });
});
