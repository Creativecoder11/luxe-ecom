import { describe, expect, it } from "vitest";
import { stripImageMetadata } from "@/lib/image-strip";
import { closingEntry, fiscalYearPeriods, lastPossibleDay, yearEndSourceId, type PeriodFacts } from "@/modules/accounting/year-end.rules";
import { checkPicks, planReceipt, planRecordReceipt } from "@/modules/inventory/transfer-rules";
import { changeDue, expectedCash, posRefundMinor } from "@/modules/pos/rules";
import { cancellationPath } from "@/modules/shipments/cancellation.rules";

describe("courier cancellation", () => {
  it("closes an unrecorded booking, fails a booked parcel, refuses later ones", () => {
    expect(cancellationPath("NOT_BOOKED", null)).toBe("CLOSE_BOOKING");
    expect(cancellationPath("BOOKED", null)).toBe("FAIL_AND_RETURN");
    expect(cancellationPath("EXCEPTION", "BOOKED")).toBe("FAIL_AND_RETURN");
    for (const s of ["PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"] as const) expect(cancellationPath(s, null), s).toBeNull();
    expect(cancellationPath("EXCEPTION", "IN_TRANSIT")).toBeNull();
  });
});

describe("batch and serial transfers", () => {
  const items = [{ id: "i1", variantId: "v1", quantity: 3, tracked: true }];
  const records = [{ id: "b1", variantId: "v1", quantity: 2, serialNo: null }, { id: "b2", variantId: "v1", quantity: 5, serialNo: null }, { id: "x", variantId: "v2", quantity: 9, serialNo: null }];
  it("needs records for exactly the units sent", () => {
    expect(checkPicks(items, records, [{ itemId: "i1", recordId: "b1", quantity: 2 }, { itemId: "i1", recordId: "b2", quantity: 1 }])).toEqual({});
    expect(checkPicks(items, records, [{ itemId: "i1", recordId: "b1", quantity: 2 }])).toHaveProperty(["records.i1"]);
    expect(checkPicks(items, records, [{ itemId: "i1", recordId: "b1", quantity: 3 }])).toHaveProperty(["records.i1"]);
    expect(checkPicks(items, records, [{ itemId: "i1", recordId: "x", quantity: 3 }])).toHaveProperty(["records.i1"]);
    expect(checkPicks(items, records, [{ itemId: "i1", recordId: "b2", quantity: 1 }, { itemId: "i1", recordId: "b2", quantity: 2 }])).toHaveProperty("records");
  });
  it("follows a short receipt and never invents units", () => {
    const { lines, errors } = planReceipt([{ id: "i1", quantity: 3 }], [{ itemId: "i1", receivedQty: 2, shortage: "LOST" }], "One box was missing");
    expect(errors).toEqual({});
    const picks = [{ itemId: "i1", recordId: "b1", quantity: 2 }, { itemId: "i1", recordId: "b2", quantity: 1 }];
    const plan = planRecordReceipt(picks, lines[0]!, new Map([["b1", 2], ["b2", 0]]));
    expect(plan.error).toBeNull();
    expect(plan.records.reduce((n, r) => n + r.received + r.lost + r.returnedToSource, 0)).toBe(3);
    expect(planRecordReceipt(picks, lines[0]!, new Map([["b1", 1]])).error).not.toBeNull();
  });
});

describe("POS cash", () => {
  it("computes change and expected cash", () => {
    expect(changeDue(12_500, 20_000)).toBe(7_500);
    expect(changeDue(12_500, 12_499)).toBeNull();
    expect(expectedCash(100_000, 45_000, 5_000)).toBe(140_000);
  });
  it("never refunds more than a line was paid, however it is split", () => {
    const line = { lineTotalMinor: 1_000, ordered: 3 };
    const parts = [0, 1, 2].map((alreadyReturned) => posRefundMinor([{ ...line, alreadyReturned, quantity: 1 }]));
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1_000);
    expect(posRefundMinor([{ ...line, alreadyReturned: 0, quantity: 3 }])).toBe(1_000);
  });
});

describe("year-end closing", () => {
  const period = (id: string, startsOn: string, endsOn: string): PeriodFacts => ({ id, name: id, startsOn, endsOn, status: "OPEN" });
  it("limits a year to 12 months", () => {
    expect(lastPossibleDay("2025-07-01")).toBe("2026-06-30");
    expect(lastPossibleDay("2024-02-29")).toBe("2025-02-28");
  });
  it("accepts contiguous periods only", () => {
    const year = { startsOn: "2025-07-01", endsOn: "2026-06-30" };
    expect(fiscalYearPeriods([period("a", "2025-07-01", "2025-12-31"), period("b", "2026-01-01", "2026-06-30")], year).ok).toBe(true);
    expect(fiscalYearPeriods([period("a", "2025-07-01", "2025-12-30"), period("b", "2026-01-01", "2026-06-30")], year).ok).toBe(false);
    expect(fiscalYearPeriods([period("a", "2025-07-01", "2025-12-31")], year).ok).toBe(false);
  });
  it("closes income and expense into retained earnings and balances", () => {
    const { lines, resultMinor } = closingEntry(
      [
        { accountId: "sales", type: "INCOME", debit: 0n, credit: 1_000n },
        { accountId: "rent", type: "EXPENSE", debit: 400n, credit: 0n },
        { accountId: "cash", type: "ASSET", debit: 600n, credit: 0n },
      ],
      "re",
    );
    expect(resultMinor).toBe(600n);
    expect(lines.reduce((n, l) => n + l.debitMinor - l.creditMinor, 0n)).toBe(0n);
    expect(lines.find((l) => l.accountId === "re")?.creditMinor).toBe(600n);
    expect(lines.some((l) => l.accountId === "cash")).toBe(false);
    expect(closingEntry([], "re")).toEqual({ lines: [], resultMinor: 0n });
  });
  it("numbers a year closed again after a reversal", () => {
    expect(yearEndSourceId("2025-07-01", 0)).toBe("2025-07-01");
    expect(yearEndSourceId("2025-07-01", 1)).toBe("2025-07-01/2");
  });
});

describe("image metadata", () => {
  // Structure only (not decodable pixels): the stripper never decodes them.
  const segment = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const jpeg = (extra: number[]) => Uint8Array.from([0xff, 0xd8, ...extra, ...segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]), ...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0x34, 0xff, 0xd9]);
  const contains = (bytes: Uint8Array, s: string) => Buffer.from(bytes).includes(Buffer.from(s, "latin1"));

  it("removes EXIF, comments and trailing data from a JPEG and keeps the picture", () => {
    const dirty = Uint8Array.from([...jpeg([...segment(0xe1, text("Exif\0\0GPS-SECRET-LOCATION")), ...segment(0xfe, text("comment-secret"))]), ...text("trailing-secret")]);
    const clean = stripImageMetadata(dirty, "jpeg")!;
    expect(clean).not.toBeNull();
    for (const s of ["GPS-SECRET-LOCATION", "comment-secret", "trailing-secret"]) expect(contains(clean, s), s).toBe(false);
    expect([...clean]).toEqual([...jpeg([])]);
  });

  it("refuses malformed files", () => {
    expect(stripImageMetadata(Uint8Array.from([0xff, 0xd8, 0x00]), "jpeg")).toBeNull();
    expect(stripImageMetadata(Uint8Array.from(text("not a png at all")), "png")).toBeNull();
    expect(stripImageMetadata(Uint8Array.from(text("RIFF")), "webp")).toBeNull();
  });
});
