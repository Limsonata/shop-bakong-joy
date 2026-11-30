import { describe, expect, it } from "vitest";
import { normalisePromoCode, promoDiscount, promoLabel } from "./promo";

describe("promo codes", () => {
  it("normalises a code typed with spaces or lower case", () => {
    expect(normalisePromoCode("  welcome10 ")).toBe("WELCOME10");
    expect(normalisePromoCode("new year")).toBe("NEWYEAR");
  });

  it("takes a percent off the subtotal", () => {
    expect(promoDiscount({ type: "percent", value: 10 }, 50)).toBe(5);
    expect(promoDiscount({ type: "percent", value: 15 }, 19.99)).toBe(3);
  });

  it("never discounts more than the cart", () => {
    expect(promoDiscount({ type: "fixed", value: 20 }, 12)).toBe(12);
    expect(promoDiscount({ type: "percent", value: 100 }, 12.5)).toBe(12.5);
    expect(promoDiscount({ type: "fixed", value: 5 }, 0)).toBe(0);
  });

  it("rounds to cents", () => {
    expect(promoDiscount({ type: "percent", value: 33 }, 10.01)).toBe(3.3);
    expect(promoDiscount({ type: "fixed", value: 4.999 }, 10)).toBe(5);
  });

  it("labels the offer for customers", () => {
    expect(promoLabel({ type: "percent", value: 10 })).toBe("10% off");
    expect(promoLabel({ type: "fixed", value: 5 })).toBe("$5.00 off");
  });
});
