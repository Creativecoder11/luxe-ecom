import { describe, expect, it } from "vitest";
import { canTransition } from "@/modules/orders/transitions";
import {
  canShipmentTransition,
  exceptionForShipmentStatus,
  isTerminalShipment,
  nextShipmentStatuses,
  orderStatusForShipment,
  SHIPMENT_DRIVEN_ORDER_STATUSES,
  SHIPMENT_STATUSES,
  shipmentStatusForOrder,
  shipmentTimestampFor,
  stuckExceptionKind,
} from "@/modules/shipments/transitions";
import { COURIER_ADAPTERS, effectiveApiStatus, getCourierAdapter } from "@/integrations/courier";

describe("shipment state machine (SRS §9)", () => {
  it("has exactly the ten required statuses", () => {
    expect([...SHIPMENT_STATUSES].sort()).toEqual(["NOT_BOOKED", "BOOKED", "PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED", "RTO_INITIATED", "RETURNED_TO_ORIGIN", "EXCEPTION"].sort());
  });
  it("follows the happy path and allows manual couriers to skip forward", () => {
    expect(canShipmentTransition("NOT_BOOKED", "BOOKED", null)).toBe(true);
    expect(canShipmentTransition("BOOKED", "PICKED_UP", null)).toBe(true);
    expect(canShipmentTransition("PICKED_UP", "IN_TRANSIT", null)).toBe(true);
    expect(canShipmentTransition("IN_TRANSIT", "OUT_FOR_DELIVERY", null)).toBe(true);
    expect(canShipmentTransition("OUT_FOR_DELIVERY", "DELIVERED", null)).toBe(true);
    expect(canShipmentTransition("BOOKED", "DELIVERED", null)).toBe(true);
  });
  it("refuses going backwards, skipping booking and leaving final statuses", () => {
    expect(canShipmentTransition("DELIVERED", "IN_TRANSIT", null)).toBe(false);
    expect(canShipmentTransition("OUT_FOR_DELIVERY", "PICKED_UP", null)).toBe(false);
    expect(canShipmentTransition("NOT_BOOKED", "DELIVERED", null)).toBe(false);
    expect(canShipmentTransition("RETURNED_TO_ORIGIN", "OUT_FOR_DELIVERY", null)).toBe(false);
    expect(isTerminalShipment("DELIVERED")).toBe(true);
    expect(isTerminalShipment("RETURNED_TO_ORIGIN")).toBe(true);
    expect(nextShipmentStatuses("DELIVERED", null)).toEqual([]);
  });
  it("handles failure, re-attempt and return to origin", () => {
    expect(canShipmentTransition("OUT_FOR_DELIVERY", "FAILED", null)).toBe(true);
    expect(canShipmentTransition("FAILED", "OUT_FOR_DELIVERY", null)).toBe(true);
    expect(canShipmentTransition("FAILED", "RTO_INITIATED", null)).toBe(true);
    expect(canShipmentTransition("RTO_INITIATED", "RETURNED_TO_ORIGIN", null)).toBe(true);
    expect(canShipmentTransition("RTO_INITIATED", "DELIVERED", null)).toBe(false);
    expect(canShipmentTransition("IN_TRANSIT", "RETURNED_TO_ORIGIN", null)).toBe(false);
  });
  it("resumes an EXCEPTION from where it was, never from nowhere", () => {
    expect(nextShipmentStatuses("EXCEPTION", "IN_TRANSIT")).toEqual(["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED"]);
    expect(canShipmentTransition("EXCEPTION", "PICKED_UP", "IN_TRANSIT")).toBe(false);
    expect(nextShipmentStatuses("EXCEPTION", null)).toEqual([]);
    expect(canShipmentTransition("EXCEPTION", "EXCEPTION", "IN_TRANSIT")).toBe(false);
  });
  it("records the first time a parcel was picked up, delivered or returned", () => {
    expect(shipmentTimestampFor("PICKED_UP")).toBe("pickedUpAt");
    expect(shipmentTimestampFor("DELIVERED")).toBe("deliveredAt");
    expect(shipmentTimestampFor("RETURNED_TO_ORIGIN")).toBe("returnedAt");
    expect(shipmentTimestampFor("IN_TRANSIT")).toBeNull();
  });
});

describe("order sync (D-052)", () => {
  it("maps shipment statuses onto the existing order workflow", () => {
    expect(orderStatusForShipment("BOOKED")).toBe("SHIPPED");
    expect(orderStatusForShipment("IN_TRANSIT")).toBe("SHIPPED");
    expect(orderStatusForShipment("OUT_FOR_DELIVERY")).toBe("OUT_FOR_DELIVERY");
    expect(orderStatusForShipment("DELIVERED")).toBe("DELIVERED");
    expect(orderStatusForShipment("FAILED")).toBe("DELIVERY_FAILED");
    expect(orderStatusForShipment("RETURNED_TO_ORIGIN")).toBe("RETURNED");
    expect(orderStatusForShipment("RTO_INITIATED")).toBeNull();
    expect(orderStatusForShipment("EXCEPTION")).toBeNull();
  });
  it("every order transition a shipment can cause is allowed by the order state machine", () => {
    const pairs: [Parameters<typeof canTransition>[0], Parameters<typeof canTransition>[1]][] = [
      ["SHIPPED", "OUT_FOR_DELIVERY"], ["SHIPPED", "DELIVERED"], ["SHIPPED", "DELIVERY_FAILED"], ["OUT_FOR_DELIVERY", "DELIVERED"],
      ["OUT_FOR_DELIVERY", "DELIVERY_FAILED"], ["DELIVERY_FAILED", "OUT_FOR_DELIVERY"], ["DELIVERY_FAILED", "RETURNED"],
    ];
    for (const [from, to] of pairs) expect(canTransition(from, to), `${from}→${to}`).toBe(true);
  });
  it("translates order-page delivery statuses into shipment events", () => {
    for (const s of SHIPMENT_DRIVEN_ORDER_STATUSES) expect(shipmentStatusForOrder(s)).not.toBeNull();
    expect(shipmentStatusForOrder("DELIVERY_FAILED")).toBe("FAILED");
    expect(shipmentStatusForOrder("RETURNED")).toBe("RETURNED_TO_ORIGIN");
    expect(shipmentStatusForOrder("CONFIRMED")).toBeNull();
  });
  it("opens review items for failures and returns, never for normal progress", () => {
    expect(exceptionForShipmentStatus("FAILED")).toBe("DELIVERY_FAILED");
    expect(exceptionForShipmentStatus("RTO_INITIATED")).toBe("RETURNED_TO_ORIGIN");
    expect(exceptionForShipmentStatus("RETURNED_TO_ORIGIN")).toBe("RETURNED_TO_ORIGIN");
    expect(exceptionForShipmentStatus("DELIVERED")).toBeNull();
  });
});

describe("stuck shipments (3-day default)", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  it("flags a moving shipment with no update for the threshold", () => {
    expect(stuckExceptionKind({ status: "IN_TRANSIT", lastEventAt: daysAgo(3), bookedAt: daysAgo(5) }, now, 3)).toBe("STUCK");
    expect(stuckExceptionKind({ status: "IN_TRANSIT", lastEventAt: daysAgo(2.9), bookedAt: daysAgo(5) }, now, 3)).toBeNull();
  });
  it("calls a booked shipment without any courier update a missing update", () => {
    expect(stuckExceptionKind({ status: "BOOKED", lastEventAt: daysAgo(4), bookedAt: daysAgo(4) }, now, 3)).toBe("MISSING_UPDATE");
  });
  it("ignores finished shipments", () => {
    expect(stuckExceptionKind({ status: "DELIVERED", lastEventAt: daysAgo(30), bookedAt: daysAgo(31) }, now, 3)).toBeNull();
    expect(stuckExceptionKind({ status: "RETURNED_TO_ORIGIN", lastEventAt: daysAgo(30), bookedAt: daysAgo(31) }, now, 3)).toBeNull();
  });
  it("uses the configured threshold", () => {
    expect(stuckExceptionKind({ status: "OUT_FOR_DELIVERY", lastEventAt: daysAgo(2), bookedAt: daysAgo(2) }, now, 1)).toBe("STUCK");
  });
});

describe("courier providers (WP6.4)", () => {
  it("declares Steadfast, Pathao and RedX, all UNCONFIGURED, even with credentials present", async () => {
    expect(Object.keys(COURIER_ADAPTERS).sort()).toEqual(["pathao", "redx", "steadfast"]);
    process.env.REDX_API_TOKEN = "test-token-not-real";
    try {
      for (const adapter of Object.values(COURIER_ADAPTERS)) {
        expect(adapter.state().state).toBe("UNCONFIGURED");
        await expect(adapter.book({ orderNumber: "X", recipientName: "A", recipientPhoneE164: "+8801712345678", address: "Dhaka", codAmountMinor: 100 })).resolves.toEqual({ ok: false, reason: "UNCONFIGURED" });
        await expect(adapter.track("T")).resolves.toEqual({ ok: false, reason: "UNCONFIGURED" });
      }
      expect(getCourierAdapter("redx")!.state()).toMatchObject({ state: "UNCONFIGURED", missingEnv: [] });
    } finally {
      delete process.env.REDX_API_TOKEN;
    }
  });
  it("never shows a provider as connected unless its adapter is configured", () => {
    expect(effectiveApiStatus({ adapter: "pathao", apiStatus: "ACTIVE" })).toBe("UNCONFIGURED");
    expect(effectiveApiStatus({ adapter: null, apiStatus: "ACTIVE" })).toBe("UNCONFIGURED");
    expect(effectiveApiStatus({ adapter: "pathao", apiStatus: "DISABLED" })).toBe("DISABLED");
  });
});
