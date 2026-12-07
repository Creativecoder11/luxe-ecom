/** Bundle rules (PRD §5). Pure. */

export const MAX_BUNDLE_COMPONENTS = 20;
export const MAX_COMPONENT_QUANTITY = 99;

export interface BundleLine {
  componentVariantId: string;
  quantity: number;
}

export interface ComponentInfo {
  productId: string;
  isBundle: boolean;
  isArchived: boolean;
}

/** Field errors for a bundle's contents; empty when valid. Bundles never contain bundles or themselves. */
export function validateBundle(
  bundle: { variantId: string; productId: string },
  lines: readonly BundleLine[],
  components: ReadonlyMap<string, ComponentInfo>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (lines.length === 0) errors.items = "Add at least one product";
  if (lines.length > MAX_BUNDLE_COMPONENTS) errors.items = `A bundle can contain at most ${MAX_BUNDLE_COMPONENTS} products`;
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    const field = `items.${i}.componentVariantId`;
    const c = components.get(line.componentVariantId);
    if (!c) errors[field] = "Choose a product";
    else if (line.componentVariantId === bundle.variantId || c.productId === bundle.productId) errors[field] = "A bundle cannot contain itself";
    else if (c.isBundle) errors[field] = "A bundle cannot contain another bundle";
    else if (c.isArchived) errors[field] = "This product is archived";
    else if (seen.has(line.componentVariantId)) errors[field] = "Already in this bundle: change its quantity instead";
    seen.add(line.componentVariantId);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_COMPONENT_QUANTITY) errors[`items.${i}.quantity`] = `1 to ${MAX_COMPONENT_QUANTITY}`;
  });
  return errors;
}

export function sameContents(a: readonly BundleLine[], b: readonly BundleLine[]): boolean {
  if (a.length !== b.length) return false;
  const quantities = new Map(a.map((l) => [l.componentVariantId, l.quantity]));
  return b.every((l) => quantities.get(l.componentVariantId) === l.quantity);
}
