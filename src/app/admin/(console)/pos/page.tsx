import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getSellSettings } from "@/modules/pos/sale.service";
import { getOpenShift, listOpenableRegisters } from "@/modules/pos/shift.service";
import { OpenShiftForm } from "./pos-forms";
import { SellScreen } from "./sell-screen";

export const metadata: Metadata = { title: "POS" };

async function Pos() {
  const actor = await requireModule("pos");
  if (!can(actor, "pos.sell")) return <AccessDenied permission="pos.sell" />;
  const shift = await getOpenShift(actor);
  const manage = can(actor, "pos.manage");
  const links = (
    <>
      <Link href="/admin/pos/receipts" className={buttonVariants({ variant: "outline" })}>Receipts</Link>
      <Link href="/admin/pos/shifts" className={buttonVariants({ variant: "outline" })}>Shifts</Link>
      {manage ? <Link href="/admin/pos/setup" className={buttonVariants({ variant: "outline" })}>Setup</Link> : null}
      {shift ? <Link href={`/admin/pos/shifts/${shift.id}`} className={buttonVariants({ variant: "outline" })}>Close shift</Link> : null}
    </>
  );
  if (!shift) {
    const registers = await listOpenableRegisters(actor);
    return (
      <>
        <AdminPageHeader title="POS" description="Open a shift to start selling. Cash only. POS needs an internet connection; there is no offline mode." actions={links} />
        <Card className="max-w-lg">
          <CardHeader><CardTitle>Open a shift</CardTitle><CardDescription>One open shift per cashier and per register.</CardDescription></CardHeader>
          <div className="px-5 pb-5">
            {registers.length === 0 ? (
              <Alert tone="warning">
                No register is free.{" "}
                {manage ? <Link href="/admin/pos/setup" className="underline">Set up a location and register</Link> : "Ask a manager to set one up or close its shift."}
              </Alert>
            ) : (
              <OpenShiftForm registers={registers.map((r) => ({ id: r.id, label: `${r.location.name} · ${r.name} (${r.code})` }))} />
            )}
          </div>
        </Card>
      </>
    );
  }
  const settings = await getSellSettings(actor);
  return (
    <>
      <AdminPageHeader
        title="POS"
        description={`${shift.register.location.name} · ${shift.register.name} · shift ${shift.number}. Cash only. POS needs an internet connection; there is no offline mode.`}
        actions={links}
      />
      <SellScreen key={shift.id} pricesIncludeTax={settings.pricesIncludeTax} />
    </>
  );
}

export default function PosPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Pos />
    </Suspense>
  );
}
