import type { Metadata } from "next";
import Link from "next/link";
import { StorefrontPageHeader } from "@/components/storefront/page-header";
import { TrackOrderForm } from "./track-order-form";

export const metadata: Metadata = {
  title: "Track your order",
  description: "Check the progress of an order with its number and phone.",
  alternates: { canonical: "/track-order" },
};

export default function TrackOrderPage() {
  return (
    <>
      <StorefrontPageHeader title="Track your order" description="Enter the order number and the phone number used for the order." />
      <div className="mx-auto max-w-xl space-y-6 px-4 py-12 sm:px-6">
        <TrackOrderForm />
        <p className="text-sm text-muted-foreground">
          Have an account? <Link href="/account/orders" className="underline underline-offset-4">See your full orders</Link>. Need help?{" "}
          <Link href="/contact" className="underline underline-offset-4">Contact us</Link>.
        </p>
      </div>
    </>
  );
}
