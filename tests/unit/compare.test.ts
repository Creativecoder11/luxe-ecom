import { describe, expect, it, vi } from "vitest";

/** P6.2 product comparison (D-080): the module is off by default and the address is parsed strictly. */
vi.mock("@/lib/db/client", () => ({ db: {} }));

import { adminModules } from "@/config/modules";
import { MAX_COMPARE, parseCompareItems } from "@/modules/catalog/compare";

describe("product comparison", () => {
  it("is a flagged module, so it is off until the owner switches it on", () => {
    expect(adminModules.find((m) => m.key === "comparison")).toMatchObject({ flagged: true, path: "catalog/comparison" });
  });
  it(`keeps up to ${MAX_COMPARE} distinct, well-formed slugs`, () => {
    expect(parseCompareItems("a-1,b,a-1,C,d,e")).toEqual(["a-1", "b", "c", "d"]);
    expect(parseCompareItems(["x", "y"])).toEqual(["x", "y"]);
    expect(parseCompareItems("../etc,<script>,ok,,-bad,bad-")).toEqual(["ok"]);
    expect(parseCompareItems(undefined)).toEqual([]);
  });
});
