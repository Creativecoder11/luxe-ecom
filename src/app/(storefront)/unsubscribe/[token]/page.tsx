import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthCard } from "@/components/auth/auth-card";
import { Alert, Skeleton } from "@/components/ui/display";
import { readUnsubscribeLink } from "@/modules/campaigns/unsubscribe.service";
import { UnsubscribeForm } from "./unsubscribe-form";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false }, referrer: "same-origin" };

/** Opening the link changes nothing (mail scanners open links); the customer confirms with the button. */
async function Unsubscribe({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await readUnsubscribeLink(token);
  if (!link) return <Alert tone="warning" title="This link is not valid">Please contact us and we will stop the messages for you.</Alert>;
  const label = link.channel === "SMS" ? "marketing SMS" : "marketing emails";
  return link.subscribed ? <UnsubscribeForm token={token} label={label} /> : <Alert tone="success">You do not receive {label} from us. Order and delivery updates still reach you.</Alert>;
}

export default function UnsubscribePage({ params }: PageProps<"/unsubscribe/[token]">) {
  return (
    <div className="mx-auto flex max-w-7xl justify-center px-4 py-16 sm:px-6">
      <AuthCard title="Unsubscribe" description="Stop marketing messages. Order and delivery updates are not affected.">
        <Suspense fallback={<Skeleton className="h-10" />}>
          <Unsubscribe params={params} />
        </Suspense>
      </AuthCard>
    </div>
  );
}
