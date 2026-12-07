/** Staff- and customer-facing labels for shipments, tracking exceptions and courier providers. */
type Tone = "neutral" | "warning" | "info" | "success" | "danger";

export const SHIPMENT_STATUS_LABEL: Record<string, string> = {
  NOT_BOOKED: "Not booked",
  BOOKED: "Booked",
  PICKED_UP: "Picked up",
  IN_TRANSIT: "In transit",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  FAILED: "Delivery failed",
  RTO_INITIATED: "Returning to us",
  RETURNED_TO_ORIGIN: "Returned to us",
  EXCEPTION: "Exception",
};

export const SHIPMENT_STATUS_TONE: Record<string, Tone> = {
  NOT_BOOKED: "neutral",
  BOOKED: "info",
  PICKED_UP: "info",
  IN_TRANSIT: "info",
  OUT_FOR_DELIVERY: "info",
  DELIVERED: "success",
  FAILED: "danger",
  RTO_INITIATED: "warning",
  RETURNED_TO_ORIGIN: "warning",
  EXCEPTION: "danger",
};

/** What the customer sees on their order page (plain language, no courier jargon). */
export const SHIPMENT_STATUS_CUSTOMER_LABEL: Record<string, string> = {
  BOOKED: "Handed to the courier",
  PICKED_UP: "Picked up by the courier",
  IN_TRANSIT: "On the way",
  OUT_FOR_DELIVERY: "Out for delivery today",
  DELIVERED: "Delivered",
  FAILED: "Delivery attempt failed: we will contact you",
  RTO_INITIATED: "Returning to the store",
  RETURNED_TO_ORIGIN: "Returned to the store",
  EXCEPTION: "Delayed: we are checking with the courier",
};

export const EXCEPTION_KIND_LABEL: Record<string, string> = {
  STUCK: "No update for too long",
  MISSING_UPDATE: "No update since booking",
  DELIVERY_FAILED: "Delivery failed",
  DAMAGED: "Damaged parcel",
  RETURNED_TO_ORIGIN: "Returned to origin",
  ADDRESS_ISSUE: "Address problem",
  CUSTOMER_UNREACHABLE: "Customer unreachable",
  OTHER: "Other",
};

/** Kinds staff can open by hand (system kinds STUCK/MISSING_UPDATE come from the stuck check). */
export const MANUAL_EXCEPTION_KINDS = ["DAMAGED", "ADDRESS_ISSUE", "CUSTOMER_UNREACHABLE", "OTHER"] as const;

export const EVENT_SOURCE_LABEL: Record<string, string> = {
  MANUAL: "Staff",
  WEBHOOK: "Courier webhook",
  POLL: "Courier tracking",
  SYSTEM: "System",
  BACKFILL: "Imported",
};

export const PROVIDER_STATUS_LABEL: Record<string, string> = {
  UNCONFIGURED: "Not connected",
  SANDBOX: "Sandbox",
  ACTIVE: "Connected",
  DISABLED: "Disabled",
};

export const PROVIDER_STATUS_TONE: Record<string, Tone> = {
  UNCONFIGURED: "neutral",
  SANDBOX: "warning",
  ACTIVE: "success",
  DISABLED: "danger",
};
