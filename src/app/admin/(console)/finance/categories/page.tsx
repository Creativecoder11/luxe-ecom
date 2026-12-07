import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listExpenseCategories } from "@/modules/finance/expense.service";
import { can } from "@/modules/identity/actor";
import { isAssignedOnly } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { CategoryActiveForm, CategoryForm } from "../finance-forms";
import { FinanceShell, NotMigrated, ScopeHidden } from "../finance-shell";

export const metadata: Metadata = { title: "Expense categories" };

async function Categories() {
  const actor = await requireStaff();
  if (!can(actor, "finance.view")) return <AccessDenied permission="finance.view" />;
  const shell = { active: "/admin/finance/categories" as const, description: "Group expenses for the register and the finance report. Inactive categories keep their expenses.", canReport: can(actor, "reports.view") };
  if (await isAssignedOnly(actor)) return <FinanceShell {...shell}><ScopeHidden /></FinanceShell>;
  const categories = await listExpenseCategories(actor);
  const manage = can(actor, "finance.manage");
  return (
    <FinanceShell {...shell}>
      {categories === null ? (
        <NotMigrated what="Expense categories are" />
      ) : (
        <>
          {manage ? <Card className="mb-4 p-5"><CategoryForm /></Card> : null}
          <Card>
            {categories.length === 0 ? (
              <EmptyState title="No expense categories yet" description="Add one to start recording expenses." className="m-4" />
            ) : (
              <Table>
                <THead>
                  <tr>
                    <Th>Category</Th>
                    <Th>State</Th>
                    <Th className="text-right">Entries</Th>
                    {manage ? <Th><span className="sr-only">Actions</span></Th> : null}
                  </tr>
                </THead>
                <TBody>
                  {categories.map((c) => (
                    <Tr key={c.id}>
                      <Td className="min-w-56">{manage ? <CategoryForm category={{ id: c.id, name: c.name }} /> : c.name}</Td>
                      <Td><Badge tone={c.isActive ? "success" : "neutral"}>{c.isActive ? "Active" : "Inactive"}</Badge></Td>
                      <Td className="text-right tabular-nums">{c._count.expenses}</Td>
                      {manage ? <Td><CategoryActiveForm categoryId={c.id} name={c.name} isActive={c.isActive} /></Td> : null}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </>
      )}
    </FinanceShell>
  );
}

export default function ExpenseCategoriesPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Categories />
    </Suspense>
  );
}
