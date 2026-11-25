import { describe, expect, it } from "vitest";
import type { OrderStatus } from "@/generated/prisma/enums";
import {
  canTransition,
  customerCanCancel,
  isStaffTransition,
  ORDER_TRANSITIONS,
  paymentEffect,
  requiresTracking,
  staffTransitionsFrom,
  stockEffect,
  timestampFor,
} from "@/modules/orders/transitions";
import { availablePaymentOperations, paymentOperationError, paymentTarget } from "@/modules/payments/transitions";

const ALL = Object.keys(ORDER_TRANSITIONS) as OrderStatus[];

describe("order state machine", () => {
  it("follows the happy path Confirmed → Processing → Packed → Shipped → Delivered (MVP 6)", () => {
    const path: OrderStatus[] = ["PENDING_CONFIRMATION", "CONFIRMED", "PROCESSING", "PACKED", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"];
    for (let i = 1; i < path.length; i++) expect(canTransition(path[i - 1]!, path[i]!), `${path[i - 1]} → ${path[i]}`).toBe(true);
  });

  it.each<[OrderStatus, OrderStatus]>([
    ["PENDING_CONFIRMATION", "SHIPPED"],
    ["PENDING_CONFIRMATION", "DELIVERED"],
    ["CONFIRMED", "PACKED"],
    ["DELIVERED", "CANCELLED"],
    ["SHIPPED", "CANCELLED"],
    ["CANCELLED", "CONFIRMED"],
    ["RETURNED", "DELIVERED"],
  ])("rejects %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it("has no transitions out of terminal states", () => {
    expect(ORDER_TRANSITIONS.CANCELLED).toEqual([]);
    expect(ORDER_TRANSITIONS.RETURNED).toEqual([]);
  });

  it("only lists real statuses as targets", () => {
    for (const from of ALL) for (const to of ORDER_TRANSITIONS[from]) expect(ALL).toContain(to);
  });

  it("keeps return states out of plain staff status changes", () => {
    expect(staffTransitionsFrom("DELIVERED")).toEqual([]);
    expect(isStaffTransition("DELIVERED", "RETURN_REQUESTED")).toBe(false);
    expect(isStaffTransition("RETURN_APPROVED", "RETURNED")).toBe(false);
    expect(isStaffTransition("RETURN_REQUESTED", "DELIVERED")).toBe(false);
    // Return to origin after a failed delivery is a courier outcome, so staff may set it.
    expect(isStaffTransition("DELIVERY_FAILED", "RETURNED")).toBe(true);
    expect(staffTransitionsFrom("PACKED")).toEqual(["SHIPPED", "CANCELLED"]);
  });

  it("lets customers cancel only before confirmation", () => {
    expect(customerCanCancel("PENDING_CONFIRMATION")).toBe(true);
    for (const s of ALL.filter((s) => s !== "PENDING_CONFIRMATION")) expect(customerCanCancel(s), s).toBe(false);
  });
});

describe("order side effects", () => {
  it("releases stock on cancellation (MVP 7) and consumes it when shipped", () => {
    expect(stockEffect("CONFIRMED", "CANCELLED")).toBe("release");
    expect(stockEffect("PACKED", "SHIPPED")).toBe("consume");
    expect(stockEffect("DELIVERY_FAILED", "RETURNED")).toBe("restock_all");
    expect(stockEffect("SHIPPED", "DELIVERED")).toBeNull();
    expect(stockEffect("PENDING_CONFIRMATION", "CONFIRMED")).toBeNull();
  });

  it("never marks cash collected just because the order was delivered", () => {
    for (const s of ALL) expect(paymentEffect(s, "COD_COLLECTION_PENDING")).not.toBe("COD_COLLECTED");
    expect(paymentEffect("DELIVERED", "COD_COLLECTION_PENDING")).toBeNull();
  });

  it("voids open COD on cancel, starts collection on ship, fails it on return to origin", () => {
    expect(paymentEffect("CANCELLED", "COD_UNPAID")).toBe("VOID");
    expect(paymentEffect("SHIPPED", "COD_UNPAID")).toBe("COD_COLLECTION_PENDING");
    expect(paymentEffect("RETURNED", "COD_COLLECTION_PENDING")).toBe("FAILED_COLLECTION");
    expect(paymentEffect("CANCELLED", "COD_COLLECTED")).toBeNull();
  });

  it("stamps the workflow timestamps and requires tracking to ship", () => {
    expect(timestampFor("CONFIRMED")).toBe("confirmedAt");
    expect(timestampFor("SHIPPED")).toBe("shippedAt");
    expect(timestampFor("DELIVERED")).toBe("deliveredAt");
    expect(timestampFor("CANCELLED")).toBe("cancelledAt");
    expect(timestampFor("PACKED")).toBeNull();
    expect(requiresTracking("SHIPPED")).toBe(true);
    expect(requiresTracking("DELIVERED")).toBe(false);
  });
});

describe("COD payment lifecycle (FR-PAY-01)", () => {
  it("moves COD_UNPAID → COD_COLLECTED → REMITTED independently of delivery (MVP 6)", () => {
    expect(paymentOperationError("collect", "COD_COLLECTION_PENDING", "SHIPPED")).toBeNull();
    expect(paymentTarget("collect")).toBe("COD_COLLECTED");
    expect(paymentOperationError("remit", "COD_COLLECTED", "SHIPPED")).toBeNull();
    expect(paymentTarget("remit")).toBe("REMITTED");
  });

  it("refuses collection before the parcel ships and double remittance", () => {
    expect(paymentOperationError("collect", "COD_UNPAID", "CONFIRMED")).toMatch(/after the order has shipped/);
    expect(paymentOperationError("remit", "REMITTED", "DELIVERED")).not.toBeNull();
    expect(paymentOperationError("remit", "COD_COLLECTION_PENDING", "DELIVERED")).not.toBeNull();
    expect(paymentOperationError("collect", "VOID", "CANCELLED")).not.toBeNull();
  });

  it("lists the operations staff can take", () => {
    expect(availablePaymentOperations("COD_COLLECTION_PENDING", "DELIVERED")).toEqual(["collect", "fail"]);
    expect(availablePaymentOperations("COD_COLLECTED", "DELIVERED")).toEqual(["remit"]);
    expect(availablePaymentOperations("FAILED_COLLECTION", "DELIVERY_FAILED")).toEqual(["collect", "reopen"]);
    expect(availablePaymentOperations("VOID", "CANCELLED")).toEqual([]);
  });
});

describe("COD outstanding", () => {
  it("counts only cash in the field, not unshipped or finished payments", async () => {
    const { OUTSTANDING_PAYMENT } = await import("@/modules/payments/transitions");
    expect([...OUTSTANDING_PAYMENT].sort()).toEqual(["COD_COLLECTED", "COD_COLLECTION_PENDING"]);
  });
});
