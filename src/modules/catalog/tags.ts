/** Product tags (PRD §5). Pure. Stored as lower-case words joined by hyphens, so a tag is also its URL value. */

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 30;

/** Letters of any script, combining marks (Bangla vowel signs), digits and single hyphens. */
const TAG = /^[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*$/u;

export function normalizeTag(raw: string): string | null {
  const tag = raw
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
  return tag.length > 0 && tag.length <= MAX_TAG_LENGTH && TAG.test(tag) ? tag : null;
}

/** Comma or line separated input. Duplicates are merged; anything that cannot be a tag is reported. */
export function parseTags(input: string): { tags: string[]; invalid: string[] } {
  const tags: string[] = [];
  const invalid: string[] = [];
  for (const part of input.split(/[,\n]/)) {
    if (!part.trim()) continue;
    const tag = normalizeTag(part);
    if (!tag) invalid.push(part.trim().slice(0, 40));
    else if (!tags.includes(tag)) tags.push(tag);
  }
  return { tags, invalid };
}

export function tagLabel(tag: string): string {
  const words = tag.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
