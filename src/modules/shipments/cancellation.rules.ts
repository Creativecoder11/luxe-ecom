/**
 * Cancelling a parcel with the courier before pick-up. Pure.
 *
 *   NOT_BOOKED (an API booking that is not recorded yet): the order is still PACKED and its stock still
 *   reserved, so the marker is closed and the order can be booked again or cancelled.
 *
 *   BOOKED: booking already moved the order to SHIPPED (stock sold, COD with the courier), and neither
 *   state machine has a way back from there. The parcel ends like any undelivered one: FAILED, then
 *   RETURNED_TO_ORIGIN once the goods are in hand, which restocks and closes the COD payment.
 */
import type { ShipmentStatus } from "@/generated/prisma/enums";
import { canShipmentTransition } from "./transitions";

export type CancellationPath = "CLOSE_BOOKING" | "FAIL_AND_RETURN";

/** Null when the courier already has (or finished with) the parcel. */
export function cancellationPath(status: ShipmentStatus, statusBeforeException: ShipmentStatus | null): CancellationPath | null {
  if (status === "NOT_BOOKED") return "CLOSE_BOOKING";
  const beforePickup = status === "BOOKED" || (status === "EXCEPTION" && statusBeforeException === "BOOKED");
  return beforePickup && canShipmentTransition(status, "FAILED", statusBeforeException) ? "FAIL_AND_RETURN" : null;
}

/** An API booking call may still be running for this long after its marker was created. */
export const BOOKING_RUNNING_MS = 2 * 60_000;

export function cancellationNote(courier: string, reason: string, reference: string): string {
  return `Cancelled with ${courier}: ${reason}${reference ? ` (reference ${reference})` : ""}`.slice(0, 300);
}
