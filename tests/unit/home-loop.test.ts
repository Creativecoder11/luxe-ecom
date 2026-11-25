import { describe, expect, it } from "vitest";
import { cloneCount, positionOf, rotate, settle, slideAt } from "@/components/storefront/home/loop";

describe("infinite slider index math", () => {
  it("adds two clones at each end, none for a single slide", () => {
    expect(cloneCount(0)).toBe(0);
    expect(cloneCount(1)).toBe(0);
    expect(cloneCount(2)).toBe(2);
    expect(cloneCount(6)).toBe(2);
  });

  it("maps track positions, clones included, to the real slide", () => {
    // Track for 4 slides: [s2 s3] s0 s1 s2 s3 [s0 s1]
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((p) => slideAt(p, 4))).toEqual([2, 3, 0, 1, 2, 3, 0, 1]);
    expect(positionOf(0, 4)).toBe(2);
    expect(positionOf(3, 4)).toBe(5);
  });

  it("wraps from the last slide to the first, one slide per step", () => {
    const n = 6;
    let p = positionOf(n - 1, n);
    p += 1; // next from the last slide lands on the clone of slide 0
    expect(slideAt(p, n)).toBe(0);
    expect(settle(p, n)).toBe(positionOf(0, n));
  });

  it("wraps from the first slide back to the last", () => {
    const n = 3;
    const p = positionOf(0, n) - 1;
    expect(slideAt(p, n)).toBe(n - 1);
    expect(settle(p, n)).toBe(positionOf(n - 1, n));
  });

  it("leaves real positions alone", () => {
    for (let i = 0; i < 5; i++) expect(settle(positionOf(i, 5), 5)).toBe(positionOf(i, 5));
  });

  it("keeps visiting every slide in order over many steps", () => {
    const n = 4;
    let p = positionOf(0, n);
    const seen: number[] = [];
    for (let step = 0; step < 9; step++) {
      p = settle(p + 1, n);
      seen.push(slideAt(p, n));
    }
    expect(seen).toEqual([1, 2, 3, 0, 1, 2, 3, 0, 1]);
  });
});

describe("tab rotation", () => {
  it("advances and wraps", () => {
    expect(rotate(0, 3)).toBe(1);
    expect(rotate(2, 3)).toBe(0);
    expect(rotate(0, 3, -1)).toBe(2);
    expect(rotate(0, 0)).toBe(0);
  });
});
