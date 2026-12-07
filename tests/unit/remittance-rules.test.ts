import { describe, expect, it } from "vitest";
import { classifyRemittanceLine, reconcileOutcome, remittablePaymentError, remittanceDifference, remittanceTotals } from "@/modules/shipments/remittance-rules";

describe("COD remittance lines (WP6.2)", () => {
  it("matches, shorts and overs against our expected COD", () => {
    expect(classifyRemittanceLine({ shipmentStatus: "DELIVERED", expectedMinor: 150000, collectedMinor: 150000 })).toBe("MATCHED");
    expect(classifyRemittanceLine({ shipmentStatus: "DELIVERED", expectedMinor: 150000, collectedMinor: 140000 })).toBe("SHORT");
    expect(classifyRemittanceLine({ shipmentStatus: "DELIVERED", expectedMinor: 150000, collectedMinor: 160000 })).toBe("OVER");
  });
  it("flags parcels that are not ours or not delivered", () => {
    expect(classifyRemittanceLine({ shipmentStatus: null, expectedMinor: 0, collectedMinor: 5000 })).toBe("UNKNOWN_PARCEL");
    expect(classifyRemittanceLine({ shipmentStatus: "OUT_FOR_DELIVERY", expectedMinor: 5000, collectedMinor: 5000 })).toBe("NOT_DELIVERED");
    expect(classifyRemittanceLine({ shipmentStatus: "RETURNED_TO_ORIGIN", expectedMinor: 5000, collectedMinor: 0 })).toBe("NOT_DELIVERED");
  });
  it("only settles payments that are with the courier or collected, never twice", () => {
    expect(remittablePaymentError("COD_COLLECTION_PENDING")).toBeNull();
    expect(remittablePaymentError("COD_COLLECTED")).toBeNull();
    expect(remittablePaymentError("REMITTED")).toMatch(/already remitted/);
    expect(remittablePaymentError("COD_UNPAID")).toMatch(/never marked/);
    expect(remittablePaymentError("FAILED_COLLECTION")).not.toBeNull();
    expect(remittablePaymentError("VOID")).not.toBeNull();
    expect(remittablePaymentError(null)).not.toBeNull();
  });
});

describe("remittance totals", () => {
  const lines = [
    { expectedMinor: 150000, collectedMinor: 150000, chargeMinor: 6000 },
    { expectedMinor: 80000, collectedMinor: 75000, chargeMinor: 6000 },
  ];
  it("adds lines exactly in minor units", () => {
    expect(remittanceTotals(lines)).toEqual({ expectedMinor: 230000, collectedMinor: 225000, chargesMinor: 12000, netDueMinor: 213000 });
    expect(remittanceTotals([])).toEqual({ expectedMinor: 0, collectedMinor: 0, chargesMinor: 0, netDueMinor: 0 });
  });
  it("difference = received + charges − expected", () => {
    const t = remittanceTotals(lines);
    expect(remittanceDifference(213000, t)).toBe(-5000); // courier paid its own net, but one parcel was short
    expect(remittanceDifference(218000, t)).toBe(0);
  });
  it("is RECONCILED only when every line matched and the money adds up", () => {
    expect(reconcileOutcome(["MATCHED", "MATCHED"], 0)).toBe("RECONCILED");
    expect(reconcileOutcome(["MATCHED", "SHORT"], 0)).toBe("DISPUTED");
    expect(reconcileOutcome(["MATCHED"], -100)).toBe("DISPUTED");
    expect(reconcileOutcome([], 0)).toBe("DISPUTED");
  });
});
