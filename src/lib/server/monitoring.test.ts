import { afterEach, describe, expect, it, vi } from "vitest";
import { isExpectedError, reportServerError } from "./monitoring";

describe("isExpectedError", () => {
  it("skips normal answers to customers and admins", () => {
    expect(isExpectedError(new Error("Bikini Bra is sold out"))).toBe(true);
    expect(isExpectedError(new Error("Only 2 left of Tank Top. Please lower the quantity."))).toBe(
      true,
    );
    expect(isExpectedError(new Error("Admin access required"))).toBe(true);
    const limited = new Error("Too many tries");
    limited.name = "RateLimitError";
    expect(isExpectedError(limited)).toBe(true);
  });

  it("reports real failures", () => {
    expect(isExpectedError(new Error("duplicate key value violates unique constraint"))).toBe(
      false,
    );
    expect(isExpectedError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isExpectedError("not an error object")).toBe(false);
  });
});

describe("reportServerError", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does nothing and never throws when SENTRY_DSN is not set", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    await expect(reportServerError(new Error("boom"), { area: "test" })).resolves.toBeUndefined();
  });
});
