/**
 * Tiny, safe markup for content pages. Pure: text in, a typed tree out. It never produces HTML, so nothing an
 * editor types can become an element or attribute other than the ones listed here.
 *
 *   ## Heading, ### Subheading      - item / * item      1. item
 *   **bold**                        [text](/path) or [text](https://…)
 *   A blank line starts a new paragraph; a single line break is kept.
 */

export type Inline = { type: "text"; text: string } | { type: "bold"; children: Inline[] } | { type: "link"; href: string; text: string };

export type Block =
  | { type: "heading"; level: 2 | 3; children: Inline[] }
  | { type: "paragraph"; lines: Inline[][] }
  | { type: "list"; ordered: boolean; items: Inline[][] };

/** Site paths ("/shop") and https addresses only. Whitespace and backslashes are refused: browsers rewrite them. */
export function isSafeLink(href: string): boolean {
  if (href.length === 0 || href.length > 500 || /[\s\\\u0000-\u001f\u007f]/.test(href)) return false;
  if (href.startsWith("/")) return !href.startsWith("//");
  if (!/^https:\/\//i.test(href)) return false;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && url.hostname !== "" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

const TOKEN = /\*\*([^*\n]{1,500})\*\*|\[([^[\]\n]{1,200})\]\(([^()\s]{1,500})\)/g;

/** Links that are not allowed stay visible as the text that was typed. */
export function parseInline(text: string, allowBold = true): Inline[] {
  const out: Inline[] = [];
  const push = (value: string) => {
    if (!value) return;
    const last = out[out.length - 1];
    if (last?.type === "text") last.text += value;
    else out.push({ type: "text", text: value });
  };
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    push(text.slice(at, match.index));
    at = match.index + match[0].length;
    const [whole, bold, label, href] = match;
    if (bold !== undefined && allowBold) out.push({ type: "bold", children: parseInline(bold, false) });
    else if (label !== undefined && href !== undefined && isSafeLink(href)) out.push({ type: "link", href, text: label });
    else push(whole);
  }
  push(text.slice(at));
  return out;
}

export function parseMarkup(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: Inline[][] = [];
  let list: { type: "list"; ordered: boolean; items: Inline[][] } | null = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "paragraph", lines: paragraph });
    if (list) blocks.push(list);
    paragraph = [];
    list = null;
  };

  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = /^(#{2,3}) +(.+)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1] === "##" ? 2 : 3, children: parseInline(heading[2] ?? "") });
      continue;
    }
    const bullet = /^[-*] +(.+)$/.exec(line);
    const numbered = bullet ? null : /^\d{1,3}[.)] +(.+)$/.exec(line);
    const item = bullet?.[1] ?? numbered?.[1];
    if (item !== undefined) {
      const ordered = numbered !== null;
      if (!list || list.ordered !== ordered) {
        flush();
        list = { type: "list", ordered, items: [] };
      }
      list.items.push(parseInline(item));
      continue;
    }
    if (list) flush();
    paragraph.push(parseInline(line));
  }
  flush();
  return blocks;
}

/** Link targets in the text that would not become links, so an editor is told before saving. */
export function findUnsafeLinks(source: string): string[] {
  const bad = new Set<string>();
  for (const match of source.matchAll(TOKEN)) {
    const href = match[3];
    if (href !== undefined && !isSafeLink(href)) bad.add(href);
    // Links inside bold text are matched by the bold token first.
    if (match[1] !== undefined) for (const nested of findUnsafeLinks(match[1])) bad.add(nested);
  }
  return [...bad];
}

export function inlineText(nodes: Inline[]): string {
  return nodes.map((n) => (n.type === "bold" ? inlineText(n.children) : n.text)).join("");
}

function blockText(block: Block): string {
  if (block.type === "heading") return inlineText(block.children);
  return (block.type === "paragraph" ? block.lines : block.items).map(inlineText).join(" ");
}

/** First paragraph as plain text, for a meta description. */
export function markupSummary(blocks: Block[], max = 155): string | null {
  const first = blocks.find((b) => b.type === "paragraph");
  if (!first) return null;
  const text = blockText(first).trim();
  return text.length <= max ? text || null : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Question-and-answer pairs a page really contains: a heading that ends with a question mark and the text
 * below it, up to the next heading. Headings without an answer are skipped.
 */
export function extractFaq(blocks: Block[]): { question: string; answer: string }[] {
  const out: { question: string; answer: string }[] = [];
  let current: { question: string; answer: string[] } | null = null;
  const close = () => {
    if (current && current.answer.length) out.push({ question: current.question, answer: current.answer.join(" ") });
    current = null;
  };
  for (const block of blocks) {
    if (block.type === "heading") {
      close();
      const question = inlineText(block.children).trim();
      if (/[?？؟]$/.test(question)) current = { question, answer: [] };
    } else if (current) {
      current.answer.push(blockText(block));
    }
  }
  close();
  return out;
}
