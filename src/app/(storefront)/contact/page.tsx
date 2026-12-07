import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { StorefrontPageHeader } from "@/components/storefront/page-header";
import { Skeleton } from "@/components/ui/display";
import { normalizeBdMobile } from "@/lib/phone";
import { getCustomerUser } from "@/modules/identity/session";
import { TICKET_CATEGORY_LABEL } from "@/modules/support/ticket.service";
import { ContactForm } from "./contact-form";

export const metadata: Metadata = {
  title: "Contact us",
  description: "Send us a question about an order, a product or anything else.",
  alternates: { canonical: "/contact" },
};

const categories = Object.entries(TICKET_CATEGORY_LABEL).map(([value, label]) => ({ value, label }));

/** Signed-in customers get their own details filled in. */
async function Contact() {
  const user = await getCustomerUser();
  const phone = user?.phone ? normalizeBdMobile(user.phone) : null;
  return <ContactForm categories={categories} defaults={{ name: user?.name ?? "", email: user?.email ?? "", phone: phone?.ok ? phone.national : "" }} />;
}

export default function ContactPage() {
  return (
    <>
      <StorefrontPageHeader title="Contact us" description="Send a message and our team will get back to you." />
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-12 sm:px-6">
        <Suspense fallback={<Skeleton className="h-96 w-full rounded-xl" />}>
          <Contact />
        </Suspense>
        <p className="text-sm text-muted-foreground">
          Waiting for a parcel? <Link href="/track-order" className="underline underline-offset-4">Track your order</Link>.
        </p>
      </div>
    </>
  );
}
