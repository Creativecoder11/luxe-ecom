import { describe, expect, it } from "vitest";
import {
  canReturnTransition,
  orderStatusAfterReturn,
  returnableQuantity,
  shouldRestock,
  suggestedRefundMinor,
  validateReturnLines,
  withinReturnWindow,
} from "@/modules/returns/rules";

const lines = [
  { orderItemId: "a", ordered: 3, alreadyReturned: 1 },
  { orderItemId: "b", ordered: 1, alreadyReturned: 0 },
];

describe("return quantities", () => {
  it("computes what is still returnable", () => {
    expect(returnableQuantity(lines[0]!)).toBe(2);
    expect(returnableQuantity({ orderItemId: "x", ordered: 1, alreadyReturned: 5 })).toBe(0);
  });

  it("accepts a valid request", () => {
    expect(validateReturnLines(lines, [{ orderItemId: "a", quantity: 2 }, { orderItemId: "b", quantity: 1 }])).toEqual({});
  });

  it("rejects empty, unknown, duplicate, fractional and excessive quantities", () => {
    expect(validateReturnLines(lines, [])).toHaveProperty("_");
    expect(validateReturnLines(lines, [{ orderItemId: "a", quantity: 0 }])).toHaveProperty("_");
    expect(validateReturnLines(lines, [{ orderItemId: "zzz", quantity: 1 }])).toHaveProperty("zzz");
    expect(validateReturnLines(lines, [{ orderItemId: "a", quantity: 3 }]).a).toMatch(/At most 2/);
    expect(validateReturnLines(lines, [{ orderItemId: "a", quantity: 1.5 }]).a).toMatch(/whole number/);
    expect(validateReturnLines(lines, [{ orderItemId: "b", quantity: -1 }]).b).toBeDefined();
    expect(validateReturnLines(lines, [{ orderItemId: "b", quantity: 1 }, { orderItemId: "b", quantity: 1 }]).b).toBeDefined();
  });
});

describe("return workflow", () => {
  it("allows REQUESTED → APPROVED → RECEIVED → COMPLETED and rejection", () => {
    expect(canReturnTransition("REQUESTED", "APPROVED")).toBe(true);
    expect(canReturnTransition("APPROVED", "RECEIVED")).toBe(true);
    expect(canReturnTransition("RECEIVED", "COMPLETED")).toBe(true);
    expect(canReturnTransition("APPROVED", "COMPLETED")).toBe(true);
    expect(canReturnTransition("REQUESTED", "REJECTED")).toBe(true);
  });

  it("cannot skip approval or reopen finished returns", () => {
    expect(canReturnTransition("REQUESTED", "COMPLETED")).toBe(false);
    expect(canReturnTransition("REJECTED", "APPROVED")).toBe(false);
    expect(canReturnTransition("COMPLETED", "REQUESTED")).toBe(false);
  });

  it("restocks only resaleable units (MVP 7)", () => {
    expect(shouldRestock("RESALEABLE")).toBe(true);
    expect(shouldRestock("DAMAGED")).toBe(false);
    expect(shouldRestock("MISSING")).toBe(false);
    expect(shouldRestock(null)).toBe(false);
  });

  it("marks the order returned only when every unit came back", () => {
    expect(orderStatusAfterReturn([{ ordered: 2, returnedTotal: 2 }, { ordered: 1, returnedTotal: 1 }])).toBe("RETURNED");
    expect(orderStatusAfterReturn([{ ordered: 2, returnedTotal: 1 }, { ordered: 1, returnedTotal: 1 }])).toBe("PARTIALLY_RETURNED");
  });
});

describe("refunds", () => {
  it("refunds the paid share of the returned units without exceeding the line", () => {
    // 3 units paid 1000 in total: 334 + 333 + 333.
    expect(suggestedRefundMinor([{ lineTotalMinor: 1000, orderedQuantity: 3, returnedQuantity: 1 }])).toBe(334);
    expect(suggestedRefundMinor([{ lineTotalMinor: 1000, orderedQuantity: 3, returnedQuantity: 3 }])).toBe(1000);
    expect(suggestedRefundMinor([{ lineTotalMinor: 1000, orderedQuantity: 3, returnedQuantity: 5 }])).toBe(1000);
  });

  it("adds lines and ignores lines with nothing returned", () => {
    expect(
      suggestedRefundMinor([
        { lineTotalMinor: 55000, orderedQuantity: 1, returnedQuantity: 1 },
        { lineTotalMinor: 20000, orderedQuantity: 2, returnedQuantity: 0 },
      ]),
    ).toBe(55000);
  });
});

describe("return window", () => {
  const delivered = new Date("2026-11-01T10:00:00Z");
  it("is open for the configured days after delivery", () => {
    expect(withinReturnWindow(delivered, 7, new Date("2026-11-08T09:00:00Z"))).toBe(true);
    expect(withinReturnWindow(delivered, 7, new Date("2026-11-08T11:00:00Z"))).toBe(false);
  });
  it("is closed when there is no delivery date or no window", () => {
    expect(withinReturnWindow(null, 7)).toBe(false);
    expect(withinReturnWindow(delivered, 0, delivered)).toBe(false);
  });
});
