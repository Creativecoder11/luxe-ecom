import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { transientDbErrorCode } from "@/lib/db/transient";

const known = (code: string) => new Prisma.PrismaClientKnownRequestError("x", { code, clientVersion: "test" });

describe("transientDbErrorCode", () => {
  it("recognises load and connectivity failures", () => {
    for (const code of ["P1001", "P1017", "P2024", "P2028", "P2034"]) expect(transientDbErrorCode(known(code))).toBe(code);
  });
  it("leaves real data errors alone (they must not be shown as 'try again')", () => {
    for (const code of ["P2002", "P2003", "P2025"]) expect(transientDbErrorCode(known(code))).toBeNull();
    expect(transientDbErrorCode(new Error("boom"))).toBeNull();
    expect(transientDbErrorCode(null)).toBeNull();
  });
});
