import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P17.5 (D-082): financial records are kept indefinitely until the owner has legal advice. The retention job may
 * touch only operational data; this fails if it ever reaches orders, payments, invoices, the ledger or audit log.
 */
const source = readFileSync(join(import.meta.dirname, "..", "..", "src", "modules", "retention", "retention.job.ts"), "utf8");
const touched = [...new Set([...source.matchAll(/\b(?:db|client|tx)\.([a-zA-Z]+)\.(?:findMany|updateMany|deleteMany|update|delete)\b/g)].map((m) => m[1]!))].sort();

describe("retention scope", () => {
  it("touches only message texts, webhook events, job runs and guest carts", () => {
    expect(touched).toEqual(["cart", "jobRun", "messageDispatch", "webhookEvent"]);
  });
  it("never names a financial or audit table", () => {
    for (const model of ["order", "payment", "invoice", "creditNote", "refund", "journalEntry", "journalLine", "codRemittance", "supplierBill", "supplierPayment", "expense", "auditLog", "creditLedgerEntry"]) {
      expect(source, model).not.toMatch(new RegExp(`\\.${model}\\.`));
    }
  });
});
