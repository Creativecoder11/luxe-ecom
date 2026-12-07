import { MapPin, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState, Skeleton } from "@/components/ui/display";
import { DISTRICTS, DIVISIONS } from "@/lib/bd-geo";
import { normalizeBdMobile } from "@/lib/phone";
import { getBusinessId } from "@/modules/business/context";
import { listAddresses, MAX_ADDRESSES } from "@/modules/customers/address.service";
import { requireCustomer } from "@/modules/identity/session";
import { AddressForm, DeleteAddressButton, SetDefaultButton } from "./address-forms";

export const metadata: Metadata = { title: "My addresses" };

const districtGroups = DIVISIONS.map((division) => ({
  division,
  options: DISTRICTS.filter((d) => d.division === division).map((d) => ({ code: d.code, name: d.name })),
}));

const PATH = "/account/addresses";

async function Addresses({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const user = await requireCustomer(PATH);
  const addresses = await listAddresses(await getBusinessId(), user.id);
  const editId = typeof sp.edit === "string" ? sp.edit : null;
  const editing = editId ? addresses.find((a) => a.id === editId) : null;
  if (editId && !editing) notFound();
  const phone = user.phone ? normalizeBdMobile(user.phone) : null;

  if (editing || sp.add) {
    return (
      <div className="space-y-4">
        <div>
          <Link href={PATH} className="text-sm text-muted-foreground hover:underline">← My addresses</Link>
          <h2 className="mt-1 text-xl font-semibold">{editing ? "Edit address" : "Add an address"}</h2>
        </div>
        <Card className="p-5">
          <AddressForm key={editing?.id ?? "new"} districts={districtGroups} address={editing ?? null} prefill={{ recipientName: user.name, phone: phone?.ok ? phone.national : "" }} />
        </Card>
      </div>
    );
  }

  const add = <Link href={`${PATH}?add=1`} className={buttonVariants({ variant: "outline" })}><Plus /> Add address</Link>;
  if (addresses.length === 0) {
    return <EmptyState icon={<MapPin />} title="No saved addresses" description="Save an address to check out faster." action={add} />;
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">My addresses</h2>
        {addresses.length < MAX_ADDRESSES ? add : null}
      </div>
      {sp.saved ? <Alert tone="success">Address saved.</Alert> : null}
      <ul className="grid gap-4 xl:grid-cols-2">
        {addresses.map((a) => (
          <li key={a.id}>
            <Card className="flex h-full flex-col gap-3 p-5 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold">{a.label || a.recipientName}</p>
                {a.isDefault ? <Badge tone="primary">Default</Badge> : null}
              </div>
              <address className="flex-1 break-words text-muted-foreground not-italic">
                {a.label ? <>{a.recipientName}<br /></> : null}
                {a.phone}<br />
                {a.addressLine}{a.area ? `, ${a.area}` : ""}<br />
                {a.upazila}, {a.districtName}{a.postcode ? ` ${a.postcode}` : ""}
              </address>
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`${PATH}?edit=${a.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Edit</Link>
                {a.isDefault ? null : <SetDefaultButton addressId={a.id} />}
                <DeleteAddressButton addressId={a.id} />
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AddressesPage({ searchParams }: PageProps<"/account/addresses">) {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
      <Addresses searchParams={searchParams} />
    </Suspense>
  );
}
