import { randomUUID } from "node:crypto";
import { Alert, Card } from "@/components/ui/display";
import { formatMoney } from "@/lib/money";
import { getOnlinePaymentOptions } from "@/modules/payments/gateway.service";
import { PayOnlineForm } from "./pay-online-form";

/** "Pay now" for an order. Renders nothing when no gateway is connected or the order cannot be paid online. */
export async function PayOnline({ businessId, publicToken }: { businessId: string; publicToken: string }) {
  const options = await getOnlinePaymentOptions(businessId, publicToken);
  if (!options) return null;
  return (
    <Card className="space-y-3 p-5 text-sm">
      <h2 className="font-semibold">Pay online</h2>
      <p className="text-muted-foreground">Pay {formatMoney(options.amountMinor, options.currency)} now instead of cash on delivery. This is optional.</p>
      <div className="flex flex-wrap items-start gap-3">
        {options.gateways.map((g) => (
          <PayOnlineForm key={g.code} publicToken={options.publicToken} provider={g.code} label={g.sandbox ? `Pay with ${g.name} (test)` : `Pay with ${g.name}`} idempotencyKey={randomUUID()} />
        ))}
      </div>
    </Card>
  );
}

/** What happened after the customer came back from the gateway. Paid is read from the order, not the address. */
export function PaymentNotice({ notice, paymentStatus }: { notice: string | undefined; paymentStatus: string }) {
  if (!notice) return null;
  if (paymentStatus === "PAID") return <Alert tone="success">We received your online payment. There is nothing to pay on delivery.</Alert>;
  if (notice === "failed") return <Alert tone="warning">The online payment did not go through. You can try again or pay cash on delivery.</Alert>;
  if (notice === "pending") return <Alert tone="info">We have no confirmation of your online payment yet. If you paid, this page will show it once it is confirmed. Please do not pay twice.</Alert>;
  if (notice === "review") return <Alert tone="warning">Our team needs to check your online payment. We will contact you. Please do not pay again.</Alert>;
  return null;
}
