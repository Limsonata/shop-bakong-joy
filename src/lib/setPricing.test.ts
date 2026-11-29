import { describe, expect, it } from "vitest";
import { clampDiscount, priceSet, type SetPriceLine } from "./setPricing";

const cents = (n: number) => Math.round(n * 100);

/** The invariant the server relies on: total == sum(unitPrice × quantity), to the cent. */
function lineTotal(lines: SetPriceLine[], unitPrices: number[]): number {
  return unitPrices.reduce(
    (sum, price, i) => sum + cents(price) * Math.round(lines[i].quantity),
    0,
  );
}

describe("priceSet", () => {
  it("applies a percent discount", () => {
    const lines = [
      { unitPrice: 10, quantity: 1 },
      { unitPrice: 20, quantity: 1 },
    ];
    const result = priceSet(lines, "percent", 10);
    expect(result.subtotal).toBe(30);
    expect(result.total).toBe(27);
    expect(result.discount).toBe(3);
    expect(lineTotal(lines, result.unitPrices)).toBe(cents(result.total));
  });

  it("applies a fixed amount discount", () => {
    const lines = [
      { unitPrice: 15, quantity: 1 },
      { unitPrice: 25, quantity: 1 },
    ];
    const result = priceSet(lines, "amount", 5);
    expect(result.total).toBe(35);
    expect(result.discount).toBe(5);
    expect(lineTotal(lines, result.unitPrices)).toBe(3500);
  });

  it("spreads the discount in proportion to each line's price", () => {
    const result = priceSet(
      [
        { unitPrice: 10, quantity: 1 },
        { unitPrice: 30, quantity: 1 },
      ],
      "percent",
      50,
    );
    expect(result.unitPrices).toEqual([5, 15]);
  });

  it("keeps whole cents and an exact total when the split doesn't divide evenly", () => {
    const lines = [
      { unitPrice: 9.99, quantity: 1 },
      { unitPrice: 9.99, quantity: 1 },
      { unitPrice: 9.99, quantity: 1 },
    ];
    const result = priceSet(lines, "amount", 1);
    for (const price of result.unitPrices) {
      expect(Math.abs(price * 100 - Math.round(price * 100))).toBeLessThan(1e-9);
    }
    expect(result.total).toBe(28.97);
    expect(lineTotal(lines, result.unitPrices)).toBe(2897);
  });

  it("counts quantities, and total always equals the sum of the lines", () => {
    const lines = [
      { unitPrice: 4.5, quantity: 3 },
      { unitPrice: 12.25, quantity: 2 },
    ];
    const result = priceSet(lines, "percent", 15);
    expect(result.subtotal).toBe(38);
    expect(lineTotal(lines, result.unitPrices)).toBe(cents(result.total));
    expect(result.total).toBeLessThanOrEqual(38);
  });

  it("never prices a line above its normal price", () => {
    const lines = [
      { unitPrice: 0.01, quantity: 1 },
      { unitPrice: 7.77, quantity: 3 },
    ];
    const result = priceSet(lines, "percent", 33);
    result.unitPrices.forEach((price, i) => expect(price).toBeLessThanOrEqual(lines[i].unitPrice));
  });

  it("never charges more than the discounted price, even when cents can't split evenly", () => {
    // 5 units at $1, $0.01 off: whole-cent unit prices can't make exactly $4.99,
    // so the customer gets the rounding (here $4.97), never the shop.
    const lines = [
      { unitPrice: 1, quantity: 2 },
      { unitPrice: 1, quantity: 3 },
    ];
    const result = priceSet(lines, "amount", 0.01);
    expect(result.total).toBeLessThanOrEqual(4.99);
    expect(lineTotal(lines, result.unitPrices)).toBe(cents(result.total));
    expect(result.discount).toBeCloseTo(5 - result.total, 10);
  });

  it("caps percent at 100% and amount at the subtotal", () => {
    const lines = [{ unitPrice: 10, quantity: 2 }];
    expect(priceSet(lines, "percent", 150).total).toBe(0);
    expect(priceSet(lines, "amount", 999).total).toBe(0);
  });

  it("ignores negative or invalid discounts", () => {
    const lines = [{ unitPrice: 10, quantity: 1 }];
    expect(priceSet(lines, "percent", -20).total).toBe(10);
    expect(priceSet(lines, "amount", Number.NaN).total).toBe(10);
  });

  it("returns zeros for an empty or free set", () => {
    expect(priceSet([], "percent", 10)).toEqual({
      subtotal: 0,
      discount: 0,
      total: 0,
      unitPrices: [],
    });
    expect(priceSet([{ unitPrice: 0, quantity: 2 }], "amount", 5).total).toBe(0);
  });

  it("treats quantity below 1 as 1 and negative prices as 0", () => {
    const result = priceSet(
      [
        { unitPrice: 10, quantity: 0 },
        { unitPrice: -5, quantity: 1 },
      ],
      "amount",
      0,
    );
    expect(result.subtotal).toBe(10);
    expect(result.total).toBe(10);
  });
});

describe("clampDiscount", () => {
  it("clamps to the valid range", () => {
    expect(clampDiscount("percent", 120, 50)).toBe(100);
    expect(clampDiscount("amount", 80, 50)).toBe(50);
    expect(clampDiscount("amount", -1, 50)).toBe(0);
    expect(clampDiscount("percent", Number.POSITIVE_INFINITY, 50)).toBe(0);
  });
});
