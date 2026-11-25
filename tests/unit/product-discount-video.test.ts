import { describe, expect, it } from "vitest";
import { applyProductDiscount, discountBadge, isDiscountActive, validateDiscount, type ProductDiscount } from "@/modules/catalog/discount";
import { detectVideoProvider, parseVideo } from "@/modules/catalog/video";

const none: ProductDiscount = { discountType: null, discountValue: 0, discountStartsAt: null, discountEndsAt: null };
const tenPercent: ProductDiscount = { discountType: "PERCENT", discountValue: 1000, discountStartsAt: null, discountEndsAt: null };
const flat50: ProductDiscount = { discountType: "FLAT", discountValue: 5000, discountStartsAt: null, discountEndsAt: null };

describe("product discounts", () => {
  it("leaves prices alone without a discount", () => {
    expect(applyProductDiscount(55000, null, none)).toEqual({ unitPriceMinor: 55000, compareAtMinor: null, discountPerUnitMinor: 0 });
    expect(applyProductDiscount(55000, 60000, null)).toEqual({ unitPriceMinor: 55000, compareAtMinor: 60000, discountPerUnitMinor: 0 });
  });

  it("takes basis points off for PERCENT (the existing 10% mug: ৳550 → ৳495)", () => {
    expect(applyProductDiscount(55000, null, tenPercent)).toEqual({ unitPriceMinor: 49500, compareAtMinor: 55000, discountPerUnitMinor: 5500 });
  });

  it("takes minor units off for FLAT and never goes below one paisa", () => {
    expect(applyProductDiscount(55000, null, flat50).unitPriceMinor).toBe(50000);
    expect(applyProductDiscount(3000, null, flat50).unitPriceMinor).toBe(1);
  });

  it("keeps the higher compare-at as the struck-through price", () => {
    expect(applyProductDiscount(55000, 70000, tenPercent).compareAtMinor).toBe(70000);
  });

  it("honours the start and end of the discount window", () => {
    const windowed = { ...tenPercent, discountStartsAt: new Date("2026-11-20T00:00:00Z"), discountEndsAt: new Date("2026-11-30T00:00:00Z") };
    expect(isDiscountActive(windowed, new Date("2026-11-19T23:59:59Z"))).toBe(false);
    expect(isDiscountActive(windowed, new Date("2026-11-25T00:00:00Z"))).toBe(true);
    expect(isDiscountActive(windowed, new Date("2026-11-30T00:00:00Z"))).toBe(false);
    expect(applyProductDiscount(55000, null, windowed, new Date("2026-12-01T00:00:00Z")).unitPriceMinor).toBe(55000);
  });

  it("caps percentages at 100% and describes the badge", () => {
    expect(applyProductDiscount(1000, null, { ...tenPercent, discountValue: 50_000 }).unitPriceMinor).toBe(1);
    expect(discountBadge(tenPercent)).toEqual({ kind: "percent", percent: 10 });
    expect(discountBadge(flat50)).toEqual({ kind: "flat", amountMinor: 5000 });
    expect(discountBadge(none)).toBeNull();
  });

  it("validates editor input", () => {
    expect(validateDiscount({ type: null, value: null, startsAt: null, endsAt: null })).toEqual({});
    expect(validateDiscount({ type: "PERCENT", value: 0, startsAt: null, endsAt: null }).discountValue).toBeDefined();
    expect(validateDiscount({ type: "PERCENT", value: 10_001, startsAt: null, endsAt: null }).discountValue).toMatch(/100%/);
    const start = new Date("2026-11-25T00:00:00Z");
    expect(validateDiscount({ type: "FLAT", value: 100, startsAt: start, endsAt: start }).discountEndsAt).toBeDefined();
  });
});

describe("product video", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ?t=10", "dQw4w9WgXcQ"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=x", "dQw4w9WgXcQ"],
  ])("parses YouTube %s", (url, id) => {
    expect(parseVideo("YOUTUBE", url)).toEqual({ provider: "YOUTUBE", id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` });
  });

  it("parses Vimeo and Dailymotion", () => {
    expect(parseVideo("VIMEO", "https://vimeo.com/76979871")?.embedUrl).toBe("https://player.vimeo.com/video/76979871");
    expect(parseVideo("DAILYMOTION", "https://www.dailymotion.com/video/x8abc12_some-title")?.embedUrl).toBe("https://www.dailymotion.com/embed/video/x8abc12");
    expect(parseVideo("DAILYMOTION", "https://dai.ly/x8abc12")?.id).toBe("x8abc12");
  });

  it("rejects other hosts, wrong providers and scripts", () => {
    expect(parseVideo("YOUTUBE", "https://evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseVideo("YOUTUBE", "https://vimeo.com/76979871")).toBeNull();
    expect(parseVideo("YOUTUBE", "javascript:alert(1)")).toBeNull();
    expect(parseVideo("YOUTUBE", "https://www.youtube.com/watch?v=short")).toBeNull();
    expect(parseVideo("VIMEO", "not a url")).toBeNull();
  });

  it("detects the provider from a pasted link", () => {
    expect(detectVideoProvider("https://youtu.be/dQw4w9WgXcQ")).toBe("YOUTUBE");
    expect(detectVideoProvider("https://vimeo.com/76979871")).toBe("VIMEO");
    expect(detectVideoProvider("https://example.com")).toBeNull();
  });
});
