import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/admin/action-form";
import { Alert, Badge, Card, Skeleton } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils/cn";
import { getBusinessId } from "@/modules/business/context";
import { requireCustomer } from "@/modules/identity/session";
import { CUSTOMER_TICKET_STATUS, getTicketForUser, TICKET_CATEGORY_LABEL } from "@/modules/support/ticket.service";
import { replySupportTicketAction } from "../../actions";

export const metadata: Metadata = { title: "Support request" };

async function Thread({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const user = await requireCustomer("/account/support");
  // Ownership is part of the query: someone else's ticket is simply not found (IDOR-safe).
  const t = await getTicketForUser(await getBusinessId(), user.id, decodeURIComponent(number));
  if (!t) notFound();
  const s = CUSTOMER_TICKET_STATUS[t.status];
  return (
    <div className="space-y-6">
      <div>
        <Link href="/account/support" className="text-sm text-muted-foreground hover:underline">← Support</Link>
        <h2 className="mt-1 text-xl font-semibold">{t.subject}</h2>
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{t.number} · {TICKET_CATEGORY_LABEL[t.category]}{t.order ? ` · ${t.order.number}` : ""} <Badge tone={s.tone}>{s.label}</Badge></p>
      </div>
      {sp.sent ? <Alert tone="success">Thanks. We received your request and will reply here.</Alert> : null}
      <ol className="space-y-3">
        {t.messages.map((m) => (
          <li key={m.id}>
            <Card className={cn("p-4 text-sm", m.authorType === "CUSTOMER" ? "" : "bg-info-soft/40")}>
              <p className="text-xs text-muted-foreground">{m.authorType === "CUSTOMER" ? "You" : `${m.authorName} (support)`} · {formatDateTime(m.createdAt)}</p>
              <p className="mt-1 whitespace-pre-line">{m.body}</p>
            </Card>
          </li>
        ))}
      </ol>
      {t.status === "CLOSED" ? (
        <p className="text-sm text-muted-foreground">This conversation is closed. <Link href="/account/support" className="underline">Send a new request</Link> if you need more help.</p>
      ) : (
        <Card className="p-5">
          <ActionForm action={replySupportTicketAction} submitLabel="Send" pendingLabel="Sending…" fields={[{ kind: "hidden", name: "number", value: t.number }, { kind: "textarea", name: "body", label: "Your message", rows: 3 }]} />
        </Card>
      )}
    </div>
  );
}

export default function ThreadPage({ params, searchParams }: PageProps<"/account/support/[number]">) {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
      <Thread params={params} searchParams={searchParams} />
    </Suspense>
  );
}
