import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function ConsoleNotFound() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-4 py-16 text-center">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        This record or page does not exist, was removed, or is not available to your account.
      </p>
      <Link href="/admin" className={`${buttonVariants()} mt-6`}>Back to dashboard</Link>
    </div>
  );
}
