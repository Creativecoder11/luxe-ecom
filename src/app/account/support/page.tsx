import { LifeBuoy } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm } from "@/components/admin/action-form";
import { Badge, Card, EmptyState, Skeleton } from "@/components/ui/display";
import { formatDate } from "@/lib/format";
import { getBusinessId } from "@/modules/business/context";
import { listOrdersForUser } from "@/modules/checkout/checkout.service";
import { requireCustomer } from "@/modules/identity/session";
import { CUSTOMER_TICKET_STATUS, listTicketsForUser, TICKET_CATEGORY_LABEL } from "@/modules/support/ticket.service";
import { createSupportTicketAction } from "../actions";

export const metadata: Metadata = { title: "Support" };


async function Support() {
  const user = await requireCustomer("/account/support");
  const businessId = await getBusinessId();
  const [tickets, orders] = await Promise.all([listTicketsForUser(businessId, user.id), listOrdersForUser(businessId, user.id)]);
  return (
    <div className="space-y-6">
      <h2 className="text-xl font-semibold">Support</h2>
      <Card className="p-5">
        <h3 className="mb-3 font-semibold">Ask for help</h3>
        <ActionForm
          action={createSupportTicketAction}
          submitLabel="Send request"
          pendingLabel="Sending…"
          columns={2}
          fields={[
            { kind: "text", name: "subject", label: "Subject", required: true, wide: true },
            { kind: "select", name: "category", label: "About", options: Object.entries(TICKET_CATEGORY_LABEL).map(([value, label]) => ({ value, label })), defaultValue: orders.length ? "ORDER" : "OTHER" },
            { kind: "select", name: "orderNumber", label: "Order", options: [{ value: "", label: "Not about an order" }, ...orders.map((o) => ({ value: o.number, label: `${o.number} · ${formatDate(o.placedAt)}` }))], defaultValue: "" },
            { kind: "textarea", name: "body", label: "How can we help?", rows: 5, required: true, wide: true },
          ]}
        />
        <p className="mt-3 text-xs text-muted-foreground">We usually reply within a day. Replies appear here; we do not send email or SMS yet.</p>
      </Card>
      {tickets.length === 0 ? (
        <EmptyState icon={<LifeBuoy />} title="No requests yet" description="Questions you send appear here with our replies." />
      ) : (
        <ul className="space-y-3">
          {tickets.map((t) => {
            const s = CUSTOMER_TICKET_STATUS[t.status];
            return (
              <li key={t.id}>
                <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div>
                    <Link href={`/account/support/${encodeURIComponent(t.number)}`} className="font-semibold hover:underline">{t.subject}</Link>
                    <p className="text-muted-foreground">{t.number} · {TICKET_CATEGORY_LABEL[t.category]}{t.order ? ` · ${t.order.number}` : ""} · updated {formatDate(t.updatedAt)}</p>
                  </div>
                  <Badge tone={s.tone}>{s.label}</Badge>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function SupportPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
      <Support />
    </Suspense>
  );
}
