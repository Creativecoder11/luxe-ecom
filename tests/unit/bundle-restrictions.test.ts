import { beforeEach, describe, expect, it, vi } from "vitest";

/** P5.5: a bundle carries the restrictions of the products it contains. Real service, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("next/cache", () => ({ cacheLife: () => undefined, cacheTag: () => undefined }));

import { blockedTitles, isNonReturnable } from "@/modules/catalog/restriction-rules";
import { getProductNotice, getProductRestrictions } from "@/modules/catalog/restriction.service";

const B = "b1";
const rule = (productId: string, over: object = {}) => ({ productId, product: { businessId: B }, blockedDistricts: [] as string[], nonReturnable: false, complianceTags: [] as string[], ...over });
const item = (bundle: string, component: string, businessId = B) => ({ bundleVariantId: `${bundle}-v`, componentVariantId: `${component}-v`, quantity: 1, bundleVariant: { productId: bundle, businessId }, componentVariant: { productId: component } });

beforeEach(() =>
  fake.reset({
    categoryRestriction: [],
    productRestriction: [rule("perfume", { blockedDistricts: ["chattogram"], complianceTags: ["flammable"] }), rule("cream", { nonReturnable: true })],
    bundleItem: [item("gift-set", "perfume"), item("gift-set", "cream"), item("plain-set", "soap")],
  }),
);

describe("restrictions of bundles", () => {
  it("unite the rules of every component with the bundle's own", async () => {
    const rules = await getProductRestrictions(B, ["gift-set", "plain-set", "perfume"]);
    expect(rules.get("gift-set")).toEqual({ blockedDistricts: ["chattogram"], nonReturnable: true, complianceTags: ["flammable"] });
    expect(rules.has("plain-set")).toBe(false);
    expect(rules.get("perfume")?.blockedDistricts).toEqual(["chattogram"]);
  });
  it("block delivery of the bundle where a component cannot go", async () => {
    const rules = await getProductRestrictions(B, ["gift-set"]);
    expect(blockedTitles([{ productId: "gift-set", productTitle: "Gift set" }], rules, "chattogram")).toEqual(["Gift set"]);
    expect(blockedTitles([{ productId: "gift-set", productTitle: "Gift set" }], rules, "dhaka")).toEqual([]);
  });
  it("ignore another business's bundle contents", async () => {
    fake.table("bundleItem").push(item("foreign-set", "perfume", "b2"));
    expect((await getProductRestrictions(B, ["foreign-set"])).has("foreign-set")).toBe(false);
  });
});

/** A component restricted only through its category (or an ancestor), not by its own row. */
function withCategoryRule() {
  fake.table("category").push({ id: "beauty", businessId: B, name: "Beauty", parentId: null }, { id: "serums", businessId: B, name: "Serums", parentId: "beauty" }, { id: "home", businessId: B, name: "Home", parentId: null });
  fake.table("product").push({ id: "serum", businessId: B, primaryCategoryId: "serums" }, { id: "spa-set", businessId: B, primaryCategoryId: "home" });
  fake.table("categoryRestriction").push({ categoryId: "beauty", category: { businessId: B }, blockedDistricts: ["sylhet"], nonReturnable: true, complianceTags: ["Cosmetic"], note: "Opened beauty items cannot be returned." });
  fake.table("bundleItem").push(item("spa-set", "serum"));
}

describe("bundles with a component restricted by category", () => {
  it("inherit the category's rules through the component", async () => {
    withCategoryRule();
    const rules = await getProductRestrictions(B, ["spa-set"]);
    expect(rules.get("spa-set")).toEqual({ blockedDistricts: ["sylhet"], nonReturnable: true, complianceTags: ["Cosmetic"] });
    expect(isNonReturnable("spa-set", rules)).toBe(true);
    expect(blockedTitles([{ productId: "spa-set", productTitle: "Spa set" }], rules, "sylhet")).toEqual(["Spa set"]);
  });

  it("are shown to shoppers on the bundle's product page, as checkout and returns enforce them", async () => {
    withCategoryRule();
    expect(await getProductNotice("spa-set")).toEqual({ nonReturnable: true, blockedDistrictNames: ["Sylhet"], note: "Opened beauty items cannot be returned." });
    // A product of a category without rules, and in no bundle, gets no notice.
    fake.table("product").push({ id: "mug", businessId: B, primaryCategoryId: "home" });
    expect(await getProductNotice("mug")).toBeNull();
  });
});
