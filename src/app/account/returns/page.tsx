import { RotateCcw } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState, Skeleton } from "@/components/ui/display";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getBusinessId } from "@/modules/business/context";
import { requireCustomer } from "@/modules/identity/session";
import { listReturnsForUser, RETURN_STATUS_TONE } from "@/modules/returns/return.service";

export const metadata: Metadata = { title: "My returns" };

/** Customer wording (staff see the inspection detail). */
const CUSTOMER_LABEL = { REQUESTED: "Requested", APPROVED: "Approved · we will collect it", RECEIVED: "Received · being checked", REJECTED: "Not accepted", COMPLETED: "Completed" } as const;

async function Returns() {
  const user = await requireCustomer("/account/returns");
  const returns = await listReturnsForUser(await getBusinessId(), user.id);
  if (returns.length === 0) {
    return <EmptyState icon={<RotateCcw />} title="No returns" description="To return something, open a delivered order and choose Request a return." action={<Link href="/account/orders" className={buttonVariants({ variant: "outline" })}>My orders</Link>} />;
  }
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold">My returns</h2>
      <ul className="space-y-3">
        {returns.map((r) => (
          <li key={r.id}>
            <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
              <div>
                <p className="font-mono font-semibold">{r.number}</p>
                <p className="text-muted-foreground">
                  Order <Link href={`/account/orders/${encodeURIComponent(r.order.number)}`} className="underline">{r.order.number}</Link> · {r.items.reduce((n, i) => n + i.quantity, 0)} item(s) · {formatDate(r.createdAt)}
                </p>
                <p className="text-muted-foreground">{r.reason}</p>
              </div>
              <div className="text-right">
                <Badge tone={RETURN_STATUS_TONE[r.status]}>{CUSTOMER_LABEL[r.status]}</Badge>
                {r.status === "COMPLETED" && r.refundMinor ? <p className="mt-1 tabular-nums">{formatMoney(r.refundMinor, r.order.currency)} {r.resolution === "STORE_CREDIT" ? "store credit" : "refund"}</p> : null}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ReturnsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
      <Returns />
    </Suspense>
  );
}
