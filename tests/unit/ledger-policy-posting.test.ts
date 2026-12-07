import { beforeEach, describe, expect, it, vi } from "vitest";

/** P13.6 (D-073): postings by owner ledger policy. Real modules, in-memory client; no ledger is written. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));

import { activeLedgerPolicies, policyAccountKey, withPolicyAccounts } from "@/modules/accounting/ledger-policies";
import { buildPolicyPosting, resolvePosting } from "@/modules/accounting/posting-rules";

const B = "b1";
// Test accounts only: the real ones are chosen by the accountant.
const config = { effectiveFrom: "2020-01-01", debitAccountId: "exp", creditAccountId: "inv" };
const policy = (key: string, over: object = {}) => ({ id: key, businessId: B, key, config, enabled: true, ...over });

beforeEach(() =>
  fake.reset({
    businessPolicy: [policy("ledger.stock_write_off"), policy("ledger.commission", { enabled: false }), policy("ledger.courier_charge"), policy("ledger.till_difference", { config: { ...config, effectiveFrom: "2999-01-01" } })],
    accountingAccount: [{ id: "exp", businessId: B, isActive: true }, { id: "inv", businessId: B, isActive: true }],
  }),
);

describe("which ledger policies run", () => {
  it("only switched on, started and built ones: courier charges never (posted with COD statements)", async () => {
    expect([...(await activeLedgerPolicies(B)).keys()]).toEqual(["ledger.stock_write_off"]);
  });
  it("with nothing switched on, the account map is unchanged and policy postings are refused", async () => {
    fake.reset({ businessPolicy: [], accountingAccount: [] });
    const map = await withPolicyAccounts(new Map(), await activeLedgerPolicies(B));
    expect(map.size).toBe(0);
    expect(resolvePosting(buildPolicyPosting("ledger.stock_write_off", 500n, "BDT"), map)).toMatchObject({ ok: false });
  });
});

describe("posting with the accountant's accounts", () => {
  it("debits the debit account for a positive amount and reverses for a negative one", async () => {
    const map = await withPolicyAccounts(new Map(), await activeLedgerPolicies(B));
    expect(map.get(policyAccountKey("ledger.stock_write_off", "debit"))).toEqual({ accountId: "exp", isActive: true });
    const lines = (n: bigint) => {
      const r = resolvePosting(buildPolicyPosting("ledger.stock_write_off", n, "BDT"), map);
      return r.ok ? r.lines.map((l) => [l.accountId, l.debitMinor, l.creditMinor]) : r.reason;
    };
    expect(lines(500n)).toEqual([["exp", 500n, 0n], ["inv", 0n, 500n]]);
    expect(lines(-200n)).toEqual([["inv", 200n, 0n], ["exp", 0n, 200n]]);
  });
  it("refuses a zero amount, another currency and an account made inactive since validation", async () => {
    expect(buildPolicyPosting("ledger.stock_write_off", 0n, "BDT")).toMatchObject({ ok: false });
    expect(buildPolicyPosting("ledger.stock_write_off", 5n, "USD")).toMatchObject({ ok: false });
    fake.table("accountingAccount")[0]!.isActive = false;
    const map = await withPolicyAccounts(new Map(), await activeLedgerPolicies(B));
    expect(resolvePosting(buildPolicyPosting("ledger.stock_write_off", 5n, "BDT"), map)).toMatchObject({ ok: false });
  });
});
