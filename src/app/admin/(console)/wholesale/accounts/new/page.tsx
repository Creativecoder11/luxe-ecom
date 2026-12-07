import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm, type RecordField } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getEligibleCustomer, listPriceListOptions, searchEligibleCustomers } from "@/modules/wholesale/account.service";
import { createAccountAction } from "../../actions";

export const metadata: Metadata = { title: "New wholesale account" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function NewAccount({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.manage")) return <AccessDenied permission="wholesale.manage" />;
  const sp = await searchParams;
  const q = first(sp.q) ?? "";
  const customerId = first(sp.customer);
  const customer = customerId ? await getEligibleCustomer(actor, customerId) : null;

  if (customer) {
    const lists = await listPriceListOptions(actor);
    const fields: RecordField[] = [
      { kind: "hidden", name: "customerId", value: customer.id },
      { kind: "text", name: "companyName", label: "Company or shop name", defaultValue: customer.name, required: true, maxLength: 160 },
      { kind: "select", name: "priceListId", label: "Price list", options: [{ value: "", label: "None (retail prices)" }, ...lists.map((l) => ({ value: l.id, label: l.name }))] },
      { kind: "text", name: "paymentTermsDays", label: "Payment terms (days)", defaultValue: "0", inputMode: "numeric", hint: "Days after the order until payment is due." },
      { kind: "text", name: "minOrder", label: "Minimum order (৳)", defaultValue: "0", inputMode: "decimal" },
      ...(can(actor, "wholesale.credit") ? [{ kind: "text" as const, name: "creditLimit", label: "Credit limit (৳)", defaultValue: "0", inputMode: "decimal" as const, hint: "0 means no orders on account." }] : []),
      { kind: "textarea", name: "note", label: "Note (staff only)", wide: true, maxLength: 1000 },
      ...(customer.hasLogin ? [{ kind: "checkbox" as const, name: "confirmLogin", label: "Confirmed with the customer that this login is theirs (it will see the account)", wide: true }] : []),
    ];
    return (
      <>
        <AdminPageHeader title="New wholesale account" description={`For ${customer.name}, ${customer.phone}. The account starts as pending.`} actions={<Link href="/admin/wholesale/accounts/new" className={buttonVariants({ variant: "outline" })}>Choose another customer</Link>} />
        <Card className="max-w-3xl p-5">
          <RecordForm idPrefix="new-account" action={createAccountAction} fields={fields} columns={2} submitLabel="Open account" pendingLabel="Opening…" />
        </Card>
      </>
    );
  }

  const rows = q ? await searchEligibleCustomers(actor, q) : [];
  return (
    <>
      <AdminPageHeader title="New wholesale account" description="Choose an existing customer. Each customer has at most one account." />
      {customerId ? <Alert tone="warning" className="mb-4">That customer was not found or already has an account.</Alert> : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Find a customer">
          <label htmlFor="nc-q" className="sr-only">Customer name or mobile number</label>
          <Input id="nc-q" name="q" defaultValue={q} placeholder="Name or mobile number" className="h-9 w-64" />
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
        </form>
      </Card>
      {q ? (
        <Card>
          <CardHeader><CardTitle>Customers without an account</CardTitle></CardHeader>
          {rows.length === 0 ? (
            <EmptyState title="No customer found" description="Customers are created by orders, won leads and staff-entered orders." className="m-4" />
          ) : (
            <Table>
              <THead><tr><Th>Customer</Th><Th>Mobile</Th><Th className="text-right">Orders</Th><Th>Login</Th><Th><span className="sr-only">Choose</span></Th></tr></THead>
              <TBody>
                {rows.map((c) => (
                  <Tr key={c.id}>
                    <Td className="font-medium">{c.name}</Td>
                    <Td className="font-mono text-xs">{c.phone}</Td>
                    <Td className="text-right tabular-nums">{c.orders}</Td>
                    <Td>{c.hasLogin ? "Yes" : <span className="text-muted-foreground">No (no portal)</span>}</Td>
                    <Td className="text-right"><Link href={`?customer=${c.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Choose</Link></Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      ) : null}
    </>
  );
}

export default function NewAccountPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewAccount searchParams={searchParams} />
    </Suspense>
  );
}
