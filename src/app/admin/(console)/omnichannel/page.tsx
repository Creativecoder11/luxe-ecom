import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getChannelStats } from "@/modules/orders/channels";
import { SOURCE_LABEL } from "@/modules/orders/labels";

export const metadata: Metadata = { title: "Channels" };

/** Connection state is stated honestly: nothing here is connected to an external API (D-010). */
const CHANNELS = [
  { source: "WEBSITE", connection: "Live", tone: "success", how: "Storefront checkout." },
  { source: "FACEBOOK_MANUAL", connection: "Manual entry", tone: "warning", how: "Staff enter Messenger/page orders with New order. Meta APIs need app approval (Release 2)." },
  { source: "PHONE", connection: "Manual entry", tone: "warning", how: "Staff enter phone orders with New order." },
  { source: "OTHER", connection: "Manual entry", tone: "neutral", how: "Any other channel, entered by staff." },
  { source: "POS", connection: "Not available", tone: "neutral", how: "Point of sale arrives in Release 2." },
  { source: "WHOLESALE", connection: "Not available", tone: "neutral", how: "Wholesale arrives in Release 2." },
] as const;

async function Channels() {
  const actor = await requireStaff();
  if (!can(actor, "orders.view")) return <AccessDenied permission="orders.view" />;
  const stats = await getChannelStats(actor);
  return (
    <>
      <AdminPageHeader
        title="Channels"
        description="Every channel lands in the same order queue, customer record and stock."
        actions={can(actor, "orders.create") ? <Link href="/admin/orders/new" className={buttonVariants({ size: "sm" })}>New manual order</Link> : undefined}
      />
      <Card>
        <Table>
          <THead><tr><Th>Channel</Th><Th>Connection</Th><Th>Orders (30 days)</Th><Th>Orders (all time)</Th><Th>Value (all time)</Th><Th>How orders arrive</Th></tr></THead>
          <TBody>
            {CHANNELS.map((c) => {
              const s = stats.get(c.source);
              return (
                <Tr key={c.source}>
                  <Td className="font-medium">{SOURCE_LABEL[c.source]}</Td>
                  <Td><Badge tone={c.tone}>{c.connection}</Badge></Td>
                  <Td className="tabular-nums">{s?.orders30Days ?? 0}</Td>
                  <Td className="tabular-nums">{s?.ordersAllTime ?? 0}</Td>
                  <Td className="tabular-nums">{formatMoney(s?.valueAllTimeMinor ?? 0)}</Td>
                  <Td className="text-sm text-muted-foreground">{c.how}</Td>
                </Tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">Cancelled orders are excluded.</p>
    </>
  );
}

export default function ChannelsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Channels />
    </Suspense>
  );
}
