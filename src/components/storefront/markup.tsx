import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import type { Block, Inline } from "@/modules/content/markup";

function renderInline(nodes: Inline[]): ReactNode {
  return nodes.map((node, i) => {
    if (node.type === "bold") return <strong key={i} className="font-semibold text-foreground">{renderInline(node.children)}</strong>;
    if (node.type === "link") {
      const className = "font-medium text-foreground underline underline-offset-4 hover:no-underline";
      return node.href.startsWith("/") ? (
        <Link key={i} href={node.href} className={className}>{node.text}</Link>
      ) : (
        <a key={i} href={node.href} className={className} rel="noopener noreferrer">{node.text}</a>
      );
    }
    return <Fragment key={i}>{node.text}</Fragment>;
  });
}

/** Renders parsed page markup as React elements; text is always escaped by React. */
export function Markup({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-4 text-[0.9375rem] leading-relaxed break-words text-foreground/90">
      {blocks.map((block, i) => {
        if (block.type === "heading") {
          return block.level === 2 ? (
            <h2 key={i} className="pt-4 text-2xl font-bold text-foreground">{renderInline(block.children)}</h2>
          ) : (
            <h3 key={i} className="pt-2 text-lg font-semibold text-foreground">{renderInline(block.children)}</h3>
          );
        }
        if (block.type === "list") {
          const items = block.items.map((item, j) => <li key={j}>{renderInline(item)}</li>);
          return block.ordered ? (
            <ol key={i} className="list-decimal space-y-1.5 pl-6">{items}</ol>
          ) : (
            <ul key={i} className="list-disc space-y-1.5 pl-6">{items}</ul>
          );
        }
        return (
          <p key={i}>
            {block.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 ? <br /> : null}
                {renderInline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
