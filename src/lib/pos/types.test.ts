import { describe, expect, it } from "vitest";
import { balanceOwed, paymentState, round2, saleCost, saleProfit, type Sale } from "./types";

function sale(overrides: Partial<Sale> = {}): Sale {
  return {
    id: "s1",
    code: "S-0001",
    soldAt: "2026-11-29",
    customerName: "Test",
    phone: "",
    address: "",
    city: "",
    channel: "walk-in" as Sale["channel"],
    deliveryMethod: "Pickup",
    deliveryFee: 0,
    deliveryStatus: "delivered",
    status: "confirmed",
    subtotal: 30,
    discount: 0,
    total: 30,
    paid: 30,
    paymentMethod: "cash",
    note: "",
    items: [
      {
        id: "i1",
        stockItemId: "st1",
        name: "Bra",
        size: "M",
        color: "Black",
        qty: 2,
        unitPrice: 15,
        unitCost: 6,
      },
    ],
    createdAt: "2026-11-29T00:00:00Z",
    ...overrides,
  };
}

describe("balanceOwed", () => {
  it("is total minus paid", () => {
    expect(balanceOwed(sale({ total: 30, paid: 10 }))).toBe(20);
  });

  it("is never negative when the customer overpaid", () => {
    expect(balanceOwed(sale({ total: 30, paid: 35 }))).toBe(0);
  });

  it("rounds away floating point noise", () => {
    expect(balanceOwed(sale({ total: 0.3, paid: 0.1 + 0.2 }))).toBe(0);
    expect(balanceOwed(sale({ total: 10.1, paid: 3.03 }))).toBe(7.07);
  });
});

describe("paymentState", () => {
  it("is unpaid when nothing was received", () => {
    expect(paymentState(sale({ paid: 0 }))).toBe("unpaid");
  });

  it("is deposit when part was paid", () => {
    expect(paymentState(sale({ total: 30, paid: 10 }))).toBe("deposit");
  });

  it("is paid when the full total was received", () => {
    expect(paymentState(sale({ total: 30, paid: 30 }))).toBe("paid");
  });

  it("is paid when floating point leaves a fraction of a cent", () => {
    expect(paymentState(sale({ total: 0.3, paid: 0.1 + 0.2 }))).toBe("paid");
  });

  it("is unpaid for a zero-total sale with nothing paid", () => {
    expect(paymentState(sale({ total: 0, paid: 0 }))).toBe("unpaid");
  });
});

describe("saleCost and saleProfit", () => {
  it("uses the cost snapshot on each line", () => {
    expect(saleCost(sale())).toBe(12);
    expect(saleProfit(sale())).toBe(18);
  });

  it("subtracts the discount from profit", () => {
    expect(saleProfit(sale({ discount: 5 }))).toBe(13);
  });

  it("does not count the delivery fee as profit", () => {
    expect(saleProfit(sale({ deliveryFee: 2, total: 32 }))).toBe(18);
  });

  it("adds up several lines", () => {
    const s = sale({
      subtotal: 47.5,
      items: [
        {
          id: "a",
          stockItemId: null,
          name: "A",
          size: "",
          color: "",
          qty: 3,
          unitPrice: 9.5,
          unitCost: 4.25,
        },
        {
          id: "b",
          stockItemId: null,
          name: "B",
          size: "",
          color: "",
          qty: 1,
          unitPrice: 19,
          unitCost: 7.1,
        },
      ],
    });
    expect(saleCost(s)).toBe(19.85);
    expect(saleProfit(s)).toBe(27.65);
  });

  it("can be negative when sold below cost", () => {
    expect(saleProfit(sale({ discount: 20 }))).toBe(-2);
  });
});

describe("round2", () => {
  it("rounds to cents and treats non-numbers as 0", () => {
    expect(round2(2.345)).toBe(2.35);
    expect(round2(Number.NaN)).toBe(0);
    expect(round2(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
