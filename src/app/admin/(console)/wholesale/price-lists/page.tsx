import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Card, CardContent, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listPriceLists } from "@/modules/wholesale/price-list.service";
import { createPriceListAction } from "../actions";
import { WholesaleNav } from "../wholesale-nav";

export const metadata: Metadata = { title: "Wholesale price lists" };

async function PriceLists() {
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const lists = await listPriceLists(actor);
  const manage = can(actor, "wholesale.manage");
  return (
    <>
      <AdminPageHeader title="Wholesale price lists" description="Prices per account, with quantity breaks. The storefront's retail prices are not changed here." actions={<WholesaleNav current="price-lists" />} />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card>
          {lists.length === 0 ? (
            <EmptyState title="No wholesale price lists yet" description="Create a list, add prices, then assign it to accounts." className="m-4" />
          ) : (
            <Table>
              <THead><tr><Th>List</Th><Th className="text-right">Products</Th><Th className="text-right">Breaks</Th><Th className="text-right">Accounts</Th></tr></THead>
              <TBody>
                {lists.map((l) => (
                  <Tr key={l.id}>
                    <Td><Link href={`/admin/wholesale/price-lists/${l.id}`} className="font-medium hover:underline">{l.name}</Link><p className="font-mono text-xs text-muted-foreground">{l.code} · {l.currency}</p></Td>
                    <Td className="text-right tabular-nums">{l._count.prices}</Td>
                    <Td className="text-right tabular-nums">{l._count.priceRules}</Td>
                    <Td className="text-right tabular-nums">{l._count.wholesaleAccounts}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        {manage ? (
          <Card>
            <CardHeader><CardTitle>New price list</CardTitle></CardHeader>
            <CardContent>
              <RecordForm idPrefix="list" action={createPriceListAction} submitLabel="Create list" pendingLabel="Creating…" fields={[{ kind: "text", name: "name", label: "Name", required: true, maxLength: 80 }, { kind: "text", name: "code", label: "Code", required: true, maxLength: 30, hint: "e.g. WHOLESALE or DEALER-A. Cannot be changed later." }]} />
            </CardContent>
          </Card>
        ) : null}
      </div>
    </>
  );
}

export default function PriceListsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <PriceLists />
    </Suspense>
  );
}
