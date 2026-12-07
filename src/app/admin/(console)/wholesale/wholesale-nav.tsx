import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

const LINKS = [
  { key: "accounts", href: "/admin/wholesale/accounts", label: "Accounts" },
  { key: "quotes", href: "/admin/wholesale/quotes", label: "Quotes" },
  { key: "price-lists", href: "/admin/wholesale/price-lists", label: "Price lists" },
] as const;

/** Links to the other wholesale lists, for page headers. */
export function WholesaleNav({ current }: { current?: (typeof LINKS)[number]["key"] }) {
  return (
    <>
      {LINKS.filter((l) => l.key !== current).map((l) => (
        <Link key={l.key} href={l.href} className={buttonVariants({ variant: "outline" })}>{l.label}</Link>
      ))}
    </>
  );
}
