import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getPosSetup } from "@/modules/pos/setup.service";
import { saveLocationAction, saveRegisterAction } from "../actions";

export const metadata: Metadata = { title: "POS setup" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Setup({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("pos");
  if (!can(actor, "pos.manage")) return <AccessDenied permission="pos.manage" />;
  const sp = await searchParams;
  const { locations, warehouses, canAddLocation } = await getPosSetup(actor);
  const registers = locations.flatMap((l) => l.posRegisters);
  const location = locations.find((l) => l.id === first(sp.location));
  const register = location ? undefined : registers.find((r) => r.id === first(sp.register));
  const adding = location || register ? null : sp.newLocation !== undefined && canAddLocation ? "location" : sp.newRegister !== undefined && locations.length ? "register" : null;

  const locationFields = (l?: (typeof locations)[number]) => [
    { kind: "hidden" as const, name: "locationId", value: l?.id ?? "" },
    { kind: "text" as const, name: "code", label: "Code", defaultValue: l?.code ?? "", hint: "Letters, digits and hyphens, e.g. SHOP-1.", required: true },
    { kind: "text" as const, name: "name", label: "Name", defaultValue: l?.name ?? "", required: true },
    {
      kind: "select" as const,
      name: "warehouseId",
      label: "Sells from warehouse",
      defaultValue: l?.warehouseId ?? "",
      required: true,
      options: [{ value: "", label: "Choose a warehouse" }, ...warehouses.map((w) => ({ value: w.id, label: w.name })), ...(l && !warehouses.some((w) => w.id === l.warehouseId) ? [{ value: l.warehouseId, label: `${l.warehouse.name} (inactive or out of scope)` }] : [])],
    },
    { kind: "textarea" as const, name: "address", label: "Address", defaultValue: l?.address ?? "", rows: 2 },
    { kind: "text" as const, name: "phone", label: "Phone", defaultValue: l?.phone ?? "" },
    { kind: "checkbox" as const, name: "isActive", label: "Active", defaultChecked: l?.isActive ?? true },
  ];
  const registerFields = (r?: (typeof registers)[number]) => [
    { kind: "hidden" as const, name: "registerId", value: r?.id ?? "" },
    { kind: "select" as const, name: "locationId", label: "Location", defaultValue: r?.locationId ?? locations[0]?.id ?? "", required: true, options: locations.map((l) => ({ value: l.id, label: l.name })) },
    { kind: "text" as const, name: "code", label: "Code", defaultValue: r?.code ?? "", hint: "Letters, digits and hyphens, e.g. TILL-1.", required: true },
    { kind: "text" as const, name: "name", label: "Name", defaultValue: r?.name ?? "", required: true },
    { kind: "checkbox" as const, name: "isActive", label: "Active", defaultChecked: r?.isActive ?? true },
  ];

  return (
    <>
      <AdminPageHeader
        title="POS setup"
        description="Retail locations sell stock from one warehouse. Each location has one or more registers."
        actions={
          <>
            <Link href="/admin/pos" className={buttonVariants({ variant: "outline" })}>Open POS</Link>
            {locations.length ? <Link href="?newRegister" className={buttonVariants({ variant: "outline" })}><Plus /> Add register</Link> : null}
            {canAddLocation ? <Link href="?newLocation" className={buttonVariants()}><Plus /> Add location</Link> : null}
          </>
        }
      />
      <Alert className="mb-6">POS takes cash only and needs an internet connection. Card, mobile wallet and offline sales are not available. A location on the default warehouse shares stock with the online store.</Alert>
      <div className="grid items-start gap-6 xl:grid-cols-[1.2fr_1fr]">
        <Card>
          {locations.length === 0 ? (
            <EmptyState title="No locations yet" className="border-0" description="Add a location, then a register." />
          ) : (
            <Table>
              <THead><tr><Th>Location</Th><Th>Warehouse</Th><Th>Registers</Th></tr></THead>
              <TBody>
                {locations.map((l) => (
                  <Tr key={l.id}>
                    <Td>
                      <Link href={`?location=${l.id}`} className="font-medium hover:underline">{l.name}</Link>
                      {!l.isActive ? <Badge className="ml-2">Inactive</Badge> : null}
                      <p className="font-mono text-xs text-muted-foreground">{l.code}</p>
                    </Td>
                    <Td>{l.warehouse.name}</Td>
                    <Td>
                      {l.posRegisters.length === 0 ? <span className="text-muted-foreground">None</span> : null}
                      <ul className="space-y-1">
                        {l.posRegisters.map((r) => (
                          <li key={r.id} className="flex flex-wrap items-center gap-2">
                            <Link href={`?register=${r.id}`} className="hover:underline">{r.name}</Link>
                            <span className="font-mono text-xs text-muted-foreground">{r.code}</span>
                            {!r.isActive ? <Badge>Inactive</Badge> : null}
                            {r.posShifts[0] ? <Link href={`/admin/pos/shifts/${r.posShifts[0].id}`}><Badge tone="info">Open shift {r.posShifts[0].number}</Badge></Link> : null}
                          </li>
                        ))}
                      </ul>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        <div>
          {location ? (
            <Card>
              <CardHeader><CardTitle>Edit {location.name}</CardTitle><CardDescription>Close open shifts before changing the warehouse or deactivating.</CardDescription></CardHeader>
              <div className="px-5 pb-5"><ActionForm key={location.id} action={saveLocationAction} fields={locationFields(location)} submitLabel="Save location" /></div>
            </Card>
          ) : register ? (
            <Card>
              <CardHeader><CardTitle>Edit {register.name}</CardTitle></CardHeader>
              <div className="px-5 pb-5"><ActionForm key={register.id} action={saveRegisterAction} fields={registerFields(register)} submitLabel="Save register" /></div>
            </Card>
          ) : adding === "location" ? (
            <Card>
              <CardHeader><CardTitle>New location</CardTitle></CardHeader>
              <div className="px-5 pb-5"><ActionForm key="new-location" action={saveLocationAction} fields={locationFields()} submitLabel="Add location" /></div>
            </Card>
          ) : adding === "register" ? (
            <Card>
              <CardHeader><CardTitle>New register</CardTitle></CardHeader>
              <div className="px-5 pb-5"><ActionForm key="new-register" action={saveRegisterAction} fields={registerFields()} submitLabel="Add register" /></div>
            </Card>
          ) : (
            <EmptyState title="Select a location or register" description="Choose one to edit it, or add a new one." />
          )}
        </div>
      </div>
    </>
  );
}

export default function SetupPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Setup searchParams={searchParams} />
    </Suspense>
  );
}
