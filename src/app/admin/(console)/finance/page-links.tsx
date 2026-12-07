import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

/** Like Pager, for a page with two lists: the page number has its own parameter name. */
export function PageLinks({ name, page, pageCount, params, basePath }: { name: string; page: number; pageCount: number; params: Record<string, string | undefined>; basePath: string }) {
  if (pageCount <= 1) return null;
  const href = (p: number) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
    if (p > 1) sp.set(name, String(p));
    const qs = sp.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };
  return (
    <nav aria-label="Pages" className="flex items-center justify-between border-t border-border px-4 py-3 text-sm">
      <span className="text-muted-foreground tabular-nums">Page {page} of {pageCount}</span>
      <span className="flex gap-2">
        {page > 1 ? <Link href={href(page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>Previous</Link> : null}
        {page < pageCount ? <Link href={href(page + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>Next</Link> : null}
      </span>
    </nav>
  );
}
