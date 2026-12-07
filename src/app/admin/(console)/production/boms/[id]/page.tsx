import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getBom, listProducibleVariants, variantLabel } from "@/modules/production/production.service";
import { BOM_STATUS } from "@/modules/production/rules";
import { bomStatusAction, newBomVersionAction } from "../../actions";
import { BomForm } from "../../production-forms";

export const metadata: Metadata = { title: "Bill of materials" };

async function BomDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("production");
  const { id } = await params;
  if (!can(actor, "production.view")) return <AccessDenied permission="production.view" />;
  const bom = await getBom(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "production.manage");
  const editable = manage && bom.status === "DRAFT";
  const variants = editable ? await listProducibleVariants(actor) : [];
  const bomId = { kind: "hidden" as const, name: "bomId", value: bom.id };
  return (
    <>
      <AdminPageHeader
        title={`${bom.name} v${bom.version}`}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={BOM_STATUS[bom.status].tone}>{BOM_STATUS[bom.status].label}</Badge> Makes {bom.outputQty} × {variantLabel(bom.variant)} <span className="font-mono">{bom.variant.sku}</span></span>}
      />
      {manage ? (
        <div className="mb-6 flex flex-wrap items-start gap-3">
          {bom.status === "DRAFT" ? <RecordForm action={bomStatusAction} idPrefix="bom-activate" submitLabel="Activate version" pendingLabel="Activating…" confirm="The product's current active version is retired. An active version cannot be edited. Save your changes below first." fields={[bomId, { kind: "hidden", name: "op", value: "activate" }]} /> : null}
          {bom.status !== "DRAFT" ? <RecordForm action={newBomVersionAction} idPrefix="bom-copy" submitLabel="Create new version" pendingLabel="Creating…" variant="outline" fields={[bomId]} /> : null}
          {bom.status !== "RETIRED" ? <RecordForm action={bomStatusAction} idPrefix="bom-retire" submitLabel="Retire version" pendingLabel="Retiring…" variant="outline" confirm="New work orders cannot use a retired version. Released work orders continue." fields={[bomId, { kind: "hidden", name: "op", value: "retire" }]} /> : null}
        </div>
      ) : null}
      {editable ? (
        <BomForm variants={variants} bom={{ id: bom.id, variantId: bom.variantId, name: bom.name, outputQty: bom.outputQty, note: bom.note ?? "", items: bom.bomItems.map((i) => ({ variantId: i.variantId, quantity: i.quantity })) }} />
      ) : (
        <Card>
          <Table>
            <THead><tr><Th>Material</Th><Th className="text-right">Per batch</Th><Th className="text-right">Current unit cost</Th></tr></THead>
            <TBody>
              {bom.bomItems.map((i) => (
                <Tr key={i.id}>
                  <Td>{variantLabel(i.variant)}<p className="font-mono text-xs text-muted-foreground">{i.variant.sku}</p></Td>
                  <Td className="text-right tabular-nums">{i.quantity}</Td>
                  <Td className="text-right tabular-nums">{i.variant.costMinor !== null ? formatMoney(i.variant.costMinor) : "No cost set"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          {bom.note ? <p className="border-t border-border p-5 text-sm text-muted-foreground">{bom.note}</p> : null}
        </Card>
      )}
      <Link href="/admin/production/boms" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Bills of materials</Link>
    </>
  );
}

export default function BomPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <BomDetail params={params} />
    </Suspense>
  );
}
