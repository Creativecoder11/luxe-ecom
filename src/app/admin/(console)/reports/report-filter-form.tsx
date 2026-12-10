"use client";

import { useRouter } from "next/navigation";
import { useRef, useTransition, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/display";

interface Props {
  /** Report path the filters apply to, e.g. `/admin/reports/sales`. */
  action: string;
  /** Link that clears every filter. */
  clear: ReactNode;
  children: ReactNode;
}

/**
 * Report filters that refresh the report with a client-side navigation instead of a full page load.
 * It builds the same query string a native GET form would (empty fields included), so URLs, bookmarks
 * and the back button behave as before. Without JavaScript it stays a plain GET form.
 * The router drops a navigation that a newer one replaces, so an older result never overwrites a newer one.
 */
export function ReportFilterForm({ action, clear, children }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const lastHref = useRef<string | null>(null);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [name, value] of new FormData(event.currentTarget)) if (typeof value === "string") query.append(name, value);
    const href = `${action}?${query}`;
    // The same filters are already loading: a second request would only repeat it.
    if (pending && href === lastHref.current) return;
    lastHref.current = href;
    startTransition(() => router.push(href, { scroll: false }));
  };

  return (
    <form action={action} method="get" onSubmit={onSubmit} aria-busy={pending} role="search" aria-label="Filter report" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
      {children}
      <div className="flex gap-2">
        <Button type="submit" variant="outline" aria-busy={pending}>
          {pending ? (
            <>
              <Spinner label="Updating report" />
              Applying
            </>
          ) : (
            "Apply filters"
          )}
        </Button>
        {clear}
      </div>
    </form>
  );
}
