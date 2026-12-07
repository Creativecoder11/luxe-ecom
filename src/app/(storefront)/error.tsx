"use client";

import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";

/** Shows no error text: only the digest, which support can match to the server log. */
export default function StorefrontError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center px-4 py-24 text-center">
      <h1 className="text-2xl font-bold sm:text-3xl">Something went wrong</h1>
      <p className="mt-3 text-muted-foreground">We could not load this page. Please try again in a moment.</p>
      {digest ? (
        <p className="mt-3 text-sm text-muted-foreground">
          If you contact us, quote reference <code className="rounded bg-surface-muted px-1.5 py-0.5">{digest}</code>.
        </p>
      ) : null}
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <Button onClick={() => retry()}>Try again</Button>
        <Link href="/shop" className={buttonVariants({ variant: "outline" })}>Go to the shop</Link>
      </div>
    </div>
  );
}
