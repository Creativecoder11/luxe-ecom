"use client";

import Link from "next/link";
import { useMemo, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

/**
 * "Add to compare" (D-080). Rendered only while the comparison module is on. The shopper's list is kept in this
 * browser only (a per-viewer convenience); the comparison page itself reads the list from its address.
 */
const KEY = "compare-items";
const MAX = 4;

const listeners = new Set<() => void>();
/** Kept in memory too, so the button still works when storage is blocked. */
let fallback = "[]";

function snapshot(): string {
  try {
    return window.localStorage.getItem(KEY) ?? "[]";
  } catch {
    return fallback;
  }
}

function subscribe(onChange: () => void) {
  const onStorage = (e: StorageEvent) => void (e.key === KEY && onChange());
  listeners.add(onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function parse(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string").slice(0, MAX) : [];
  } catch {
    return [];
  }
}

function write(items: string[]) {
  fallback = JSON.stringify(items);
  try {
    window.localStorage.setItem(KEY, fallback);
  } catch {
    // Storage blocked: the in-memory list lasts for this visit only.
  }
  for (const listener of listeners) listener();
}

export function CompareButton({ slug }: { slug: string }) {
  const raw = useSyncExternalStore(subscribe, snapshot, () => "[]");
  const items = useMemo(() => parse(raw), [raw]);
  const added = items.includes(slug);
  const full = !added && items.length >= MAX;
  const toggle = () => write(added ? items.filter((s) => s !== slug) : [...items, slug]);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
      <Button variant="outline" size="sm" onClick={toggle} disabled={full} aria-pressed={added}>
        {added ? "Remove from compare" : "Add to compare"}
      </Button>
      {full ? <span className="text-muted-foreground">You can compare up to {MAX} products.</span> : null}
      {items.length > 0 ? (
        <Link href={`/compare?items=${items.join(",")}`} className="underline">
          Compare ({items.length})
        </Link>
      ) : null}
    </div>
  );
}
