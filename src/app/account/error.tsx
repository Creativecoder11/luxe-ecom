"use client";

import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";

/** Shows no error text: only the digest, which support can match to the server log. */
export default function AccountError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center px-4 py-12 text-center">
      <h2 className="text-xl font-semibold">We could not load this page</h2>
      <p className="mt-3 text-sm text-muted-foreground">Please try again. Your account and orders are not affected.</p>
      {digest ? (
        <p className="mt-3 text-sm text-muted-foreground">
          If you contact us, quote reference <code className="rounded bg-surface-muted px-1.5 py-0.5">{digest}</code>.
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Button onClick={() => retry()}>Try again</Button>
        <Link href="/account" className={buttonVariants({ variant: "outline" })}>Back to my account</Link>
      </div>
    </div>
  );
}
