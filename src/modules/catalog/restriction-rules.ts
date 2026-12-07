/** Product restrictions (SRS §3). Pure. */

export interface ProductRestrictionRule {
  blockedDistricts: readonly string[];
  nonReturnable: boolean;
}

type Rules = ReadonlyMap<string, ProductRestrictionRule>;

/** Titles of the lines whose product cannot be delivered to a district (each once). */
export function blockedTitles(lines: readonly { productId: string; productTitle: string }[], rules: Rules, districtCode: string): string[] {
  return [...new Set(lines.filter((l) => rules.get(l.productId)?.blockedDistricts.includes(districtCode)).map((l) => l.productTitle))];
}

export function isNonReturnable(productId: string | null, rules: Rules): boolean {
  return !!productId && !!rules.get(productId)?.nonReturnable;
}

/** What applies to a product: its own restriction together with those of its category and every ancestor. */
export interface EffectiveRestriction extends ProductRestrictionRule {
  complianceTags: readonly string[];
}

/** The category and its ancestors, nearest first. Stops at a missing parent or a cycle. */
export function categoryChain(categoryId: string, parentOf: ReadonlyMap<string, string | null>): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  for (let id: string | null = categoryId; id && !seen.has(id); id = parentOf.get(id) ?? null) {
    seen.add(id);
    chain.push(id);
  }
  return chain;
}

/** Districts and tags are united (tags ignoring case); one non-returnable source is enough. Null without sources. */
export function mergeRestrictions(sources: readonly EffectiveRestriction[]): EffectiveRestriction | null {
  if (sources.length === 0) return null;
  const tags = new Map<string, string>();
  for (const tag of sources.flatMap((s) => s.complianceTags)) if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  return {
    blockedDistricts: [...new Set(sources.flatMap((s) => s.blockedDistricts))],
    nonReturnable: sources.some((s) => s.nonReturnable),
    complianceTags: [...tags.values()],
  };
}

/** "fragile, Fragile , 18+" → ["fragile", "18+"]; at most 10 tags of 40 characters. */
export function parseComplianceTags(input: string): string[] {
  const seen = new Map<string, string>();
  for (const part of input.split(",")) {
    const tag = part.trim().slice(0, 40);
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  }
  return [...seen.values()].slice(0, 10);
}
