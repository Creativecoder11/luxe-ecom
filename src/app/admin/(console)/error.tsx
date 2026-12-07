"use client";

import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";

/** Shows no error text: only the digest, which matches the server log. */
export default function ConsoleError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center px-4 py-16 text-center">
      <h1 className="text-2xl font-bold">This page could not be loaded</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        Something went wrong on our side. Try again. If you were saving something, check whether it was saved before you repeat it.
      </p>
      {digest ? (
        <p className="mt-3 text-sm text-muted-foreground">
          If it keeps happening, report reference <code className="rounded bg-surface-muted px-1.5 py-0.5">{digest}</code>.
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Button onClick={() => retry()}>Try again</Button>
        <Link href="/admin" className={buttonVariants({ variant: "outline" })}>Back to dashboard</Link>
      </div>
    </div>
  );
}
