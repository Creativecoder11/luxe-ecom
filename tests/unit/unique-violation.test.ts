import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { isUniqueViolationOn } from "@/lib/db/unique";

const KEY = { index: "return_requests_idempotencyKey_key", table: "return_requests", fields: ["idempotencyKey"] } as const;

/** A P2002 shaped the way Prisma 7 builds it from a pg driver adapter error. */
const p2002 = (cause: unknown, code = "P2002") =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code, clientVersion: "test", meta: { driverAdapterError: { cause } } });

describe("isUniqueViolationOn", () => {
  it("matches the named index", () => {
    expect(isUniqueViolationOn(p2002({ kind: "UniqueConstraintViolation", constraint: { index: KEY.index }, table: KEY.table }), KEY)).toBe(true);
  });

  it("matches the key's fields on its table when PostgreSQL names no constraint, quoted or not", () => {
    expect(isUniqueViolationOn(p2002({ constraint: { fields: ['"idempotencyKey"'] }, table: "return_requests" }), KEY)).toBe(true);
    expect(isUniqueViolationOn(p2002({ constraint: { fields: ["idempotencyKey"] }, table: "return_requests" }), KEY)).toBe(true);
  });

  it("does not match any other unique key of the same write", () => {
    // The return's document number, the refund's request key and number: none of them is the return's key.
    expect(isUniqueViolationOn(p2002({ constraint: { index: "return_requests_businessId_number_key" }, table: KEY.table }), KEY)).toBe(false);
    expect(isUniqueViolationOn(p2002({ constraint: { index: "refunds_idempotencyKey_key" }, table: "refunds" }), KEY)).toBe(false);
    expect(isUniqueViolationOn(p2002({ constraint: { fields: ["idempotencyKey"] }, table: "refunds" }), KEY)).toBe(false);
    expect(isUniqueViolationOn(p2002({ constraint: { fields: ["businessId", "number"] }, table: KEY.table }), KEY)).toBe(false);
    expect(isUniqueViolationOn(p2002({ constraint: { fields: ["idempotencyKey", "businessId"] }, table: KEY.table }), KEY)).toBe(false);
  });

  it("does not guess when the error does not say which key failed", () => {
    expect(isUniqueViolationOn(p2002({ kind: "UniqueConstraintViolation" }), KEY)).toBe(false);
    expect(isUniqueViolationOn(p2002(undefined), KEY)).toBe(false);
    expect(isUniqueViolationOn(new Prisma.PrismaClientKnownRequestError("x", { code: "P2002", clientVersion: "test" }), KEY)).toBe(false);
  });

  it("ignores other error codes and other errors", () => {
    expect(isUniqueViolationOn(p2002({ constraint: { index: KEY.index } }, "P2003"), KEY)).toBe(false);
    expect(isUniqueViolationOn(new Error("Unique constraint failed"), KEY)).toBe(false);
    expect(isUniqueViolationOn(null, KEY)).toBe(false);
  });
});
