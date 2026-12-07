import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert } from "@/components/ui/display";
import { quoteWriter } from "@/modules/distribution/rep-scope";
import { listRepOptions } from "@/modules/distribution/rep.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getQuoteFormData } from "@/modules/wholesale/quote.service";
import { businessDateKey } from "@/modules/wholesale/rules";
import { WholesaleNav } from "../../wholesale-nav";
import { QuoteForm } from "../quote-form";

export const metadata: Metadata = { title: "New quote" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function NewQuote({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.manage") && !can(actor, "wholesale.create")) return <AccessDenied permission="wholesale.create" />;
  if (!(await quoteWriter(actor))) return <Alert tone="warning" title="Not set up as a sales rep">Ask a manager to link your account to an active sales rep. The sales reps module must also be on.</Alert>;
  const sp = await searchParams;
  const data = await getQuoteFormData(actor);
  const reps = data.asRep ? [] : await listRepOptions(actor);
  const accountId = typeof sp.account === "string" && data.accounts.some((a) => a.id === sp.account) ? sp.account : "";
  return (
    <>
      <AdminPageHeader title="New quote" description="Saved as a draft with prices from the account's list." actions={<WholesaleNav />} />
      {data.accounts.length === 0 ? (
        <Alert tone="warning">{data.asRep ? "None of your dealers has an active account." : "There is no active wholesale account."} {data.asRep ? "Ask a manager." : <><Link href="/admin/wholesale/accounts" className="underline">Open or activate one</Link> first.</>}</Alert>
      ) : (
        <QuoteForm asRep={data.asRep} accounts={data.accounts} variants={data.variants} reps={reps} today={businessDateKey()} initial={{ quoteId: null, accountId, salesRepId: "", validUntil: "", deliveryFee: "", note: "", items: [] }} />
      )}
    </>
  );
}

export default function NewQuotePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewQuote searchParams={searchParams} />
    </Suspense>
  );
}
