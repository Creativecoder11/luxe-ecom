import { describe, expect, it } from "vitest";
import { assertSafeE2eDatabase, assertSafeTestDatabase, supabaseProjectRef } from "../support/test-db-guard";

const pooler = (ref: string, db: string, host = "aws-1-ap-northeast-1.pooler.supabase.com") => `postgresql://postgres.${ref}:pw@${host}:5432/${db}`;
const DEV = pooler("devref", "postgres");

describe("assertSafeE2eDatabase", () => {
  it("accepts a *_e2e database in a different project, or beside the development one locally", () => {
    expect(assertSafeE2eDatabase(pooler("e2eref", "luxe_e2e"), DEV).pathname).toBe("/luxe_e2e");
    expect(assertSafeE2eDatabase("postgresql://a:1@localhost:5432/luxe_e2e", "postgresql://a:1@localhost:5432/luxe").pathname).toBe("/luxe_e2e");
  });
  it("refuses the development project, the development database, another name and a missing URL", () => {
    expect(() => assertSafeE2eDatabase(pooler("devref", "luxe_e2e"), DEV)).toThrow(/same Supabase project/);
    expect(() => assertSafeE2eDatabase("postgresql://a:1@localhost/luxe_e2e", "postgresql://b:2@localhost:5432/luxe_e2e")).toThrow(/same database/);
    expect(() => assertSafeE2eDatabase(pooler("e2eref", "luxe_test"), DEV)).toThrow(/_e2e/);
    expect(() => assertSafeE2eDatabase("", DEV)).toThrow(/E2E_DATABASE_URL is not set/);
    expect(() => assertSafeE2eDatabase(pooler("e2eref", "luxe_e2e"), undefined)).toThrow(/DATABASE_URL is not set/);
  });
});

describe("assertSafeTestDatabase", () => {
  it("accepts a *_test database in a different Supabase project", () => {
    expect(assertSafeTestDatabase(pooler("testref", "luxe_ecom_test", "aws-0-ap-southeast-2.pooler.supabase.com"), DEV).pathname).toBe("/luxe_ecom_test");
  });
  it("refuses missing or identical URLs", () => {
    expect(() => assertSafeTestDatabase(undefined, DEV)).toThrow(/not set/);
    expect(() => assertSafeTestDatabase(DEV, DEV)).toThrow(/must differ/);
  });
  it("refuses a database whose name does not end with _test (e.g. the dev 'postgres')", () => {
    expect(() => assertSafeTestDatabase(pooler("testref", "postgres"), DEV)).toThrow(/_test/);
  });
  it("refuses a *_test database inside the dev Supabase project", () => {
    expect(() => assertSafeTestDatabase(pooler("devref", "luxe_ecom_test"), DEV)).toThrow(/same Supabase project/);
  });
  it("refuses the same server and database name even with other credentials", () => {
    expect(() => assertSafeTestDatabase("postgresql://a:1@localhost:5432/app_test", "postgresql://b:2@localhost/app_test")).toThrow(/same database/);
  });
  it("never echoes the password", () => {
    try {
      assertSafeTestDatabase(pooler("devref", "x_test").replace(":pw@", ":s3cret@"), DEV);
    } catch (e) {
      expect(String(e)).not.toContain("s3cret");
    }
  });
  it("reads project refs from pooler users and direct hosts", () => {
    expect(supabaseProjectRef(new URL(DEV))).toBe("devref");
    expect(supabaseProjectRef(new URL("postgresql://postgres:pw@db.abc123.supabase.co:5432/postgres"))).toBe("abc123");
    expect(supabaseProjectRef(new URL("postgresql://u:p@localhost/x_test"))).toBeNull();
  });
});
