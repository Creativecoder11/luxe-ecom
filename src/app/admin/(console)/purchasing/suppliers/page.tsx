import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { isModuleEnabled } from "@/modules/features/flags";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { getSupplier, listSuppliersPage } from "@/modules/purchasing/purchasing.service";
import { Pager } from "../../pager";
import { SupplierForm, type SupplierValue } from "./supplier-form";

export const metadata: Metadata = { title: "Suppliers" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Suppliers({ searchParams }: Pick<PageProps<"/admin/purchasing/suppliers">, "searchParams">) {
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "purchasing.view")) return <AccessDenied permission="purchasing.view" />;
  const sp = await searchParams;
  const q = first(sp.q);
  const [result, editing, billsOn] = await Promise.all([
    listSuppliersPage(actor, { q, page: Number(first(sp.page) ?? 1) || 1 }),
    typeof sp.edit === "string" ? getSupplier(actor, sp.edit) : null,
    can(actor, "payables.view") ? isModuleEnabled(actor.businessId, "payables") : false,
  ]);
  const suppliers = result.rows;
  const canEdit = can(actor, "purchasing.manage");
  const keep = (edit: string) => `?${new URLSearchParams({ ...(q ? { q } : {}), ...(result.page > 1 ? { page: String(result.page) } : {}), edit })}`;
  const value: SupplierValue | null =
    editing && canEdit
      ? { id: editing.id, name: editing.name, contactName: editing.contactName ?? "", phone: editing.phone ?? "", email: editing.email ?? "", address: editing.address ?? "", notes: editing.notes ?? "", isActive: editing.isActive }
      : sp.new !== undefined && canEdit
        ? { name: "", contactName: "", phone: "", email: "", address: "", notes: "", isActive: true }
        : null;
  return (
    <>
      <AdminPageHeader
        title="Suppliers"
        description="Who you buy stock from."
        actions={
          <>
            <Link href="/admin/purchasing" className={buttonVariants({ variant: "outline" })}>Purchase orders</Link>
            {canEdit ? <Link href="?new" className={buttonVariants()}><Plus /> Add supplier</Link> : null}
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
        <div className="min-w-0 space-y-4">
          <Card className="p-3">
            <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Search suppliers">
              <label htmlFor="sup-q" className="sr-only">Search suppliers</label>
              <Input id="sup-q" name="q" defaultValue={q ?? ""} placeholder="Name, contact, phone or email" className="h-9 w-64" />
              <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
              {q ? <Link href="/admin/purchasing/suppliers" className={buttonVariants({ variant: "ghost", size: "sm" })}>Clear</Link> : null}
            </form>
          </Card>
          <Card>
            {suppliers.length === 0 ? (
              q ? <EmptyState title="No suppliers match" className="border-0" description="Try a different search." /> : <EmptyState title="No suppliers yet" className="border-0" description="Add the people and companies you buy stock from." />
            ) : (
              <Table>
                <THead><tr><Th>Supplier</Th><Th>Contact</Th><Th className="text-right">POs</Th><Th>Performance</Th>{billsOn ? <Th>Bills</Th> : null}</tr></THead>
                <TBody>
                  {suppliers.map((s) => (
                    <Tr key={s.id}>
                      <Td>
                        <Link href={keep(s.id)} className="font-medium hover:underline">{s.name}</Link>
                        {!s.isActive ? <Badge className="ml-2">Inactive</Badge> : null}
                      </Td>
                      <Td className="text-sm text-muted-foreground">{[s.contactName, s.phone].filter(Boolean).join(" · ") || "—"}</Td>
                      <Td className="text-right tabular-nums">{s._count.purchaseOrders ? <Link href={`/admin/purchasing?supplier=${s.id}`} className="underline" aria-label={`${s._count.purchaseOrders} purchase orders from ${s.name}`}>{s._count.purchaseOrders}</Link> : 0}</Td>
                      <Td><Link href={`/admin/purchasing/suppliers/${s.id}`} className="underline" aria-label={`Performance of ${s.name}`}>View</Link></Td>
                      {billsOn ? <Td><Link href={`/admin/purchasing/bills?filter=all&supplier=${s.id}`} className="underline" aria-label={`Bills from ${s.name}`}>View bills</Link></Td> : null}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <Pager page={result.page} pageCount={result.pageCount} params={{ q }} basePath="/admin/purchasing/suppliers" />
          </Card>
        </div>
        <div className="min-w-0">
          {value ? (
            <Card>
              <CardHeader><CardTitle>{value.id ? `Edit “${value.name}”` : "New supplier"}</CardTitle></CardHeader>
              <div className="px-5 pb-5"><SupplierForm key={value.id ?? "new"} value={value} /></div>
            </Card>
          ) : editing ? (
            <Card>
              <CardHeader><CardTitle>{editing.name}</CardTitle></CardHeader>
              <dl className="space-y-2 px-5 pb-5 text-sm">
                {([["Contact person", editing.contactName], ["Phone", editing.phone], ["Email", editing.email], ["Address", editing.address], ["Notes", editing.notes]] as const).map(([term, text]) => (
                  <div key={term}><dt className="text-muted-foreground">{term}</dt><dd>{text || "—"}</dd></div>
                ))}
              </dl>
            </Card>
          ) : (
            <EmptyState title="Select a supplier" description={canEdit ? "Choose a supplier to edit, or add a new one." : "Choose a supplier to see its details."} />
          )}
        </div>
      </div>
    </>
  );
}

export default function SuppliersPage({ searchParams }: PageProps<"/admin/purchasing/suppliers">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Suppliers searchParams={searchParams} />
    </Suspense>
  );
}
