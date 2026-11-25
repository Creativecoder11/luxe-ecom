import { describe, expect, it } from "vitest";
import { assertSafeTestDatabase, supabaseProjectRef } from "../support/test-db-guard";

const pooler = (ref: string, db: string, host = "aws-1-ap-northeast-1.pooler.supabase.com") => `postgresql://postgres.${ref}:pw@${host}:5432/${db}`;
const DEV = pooler("devref", "postgres");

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
