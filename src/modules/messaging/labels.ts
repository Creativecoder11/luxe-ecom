/** Staff-facing labels for message delivery statuses (client-safe). */
export const DISPATCH_STATUS_LABEL: Record<string, string> = {
  QUEUED: "Queued",
  SENT: "Sent",
  DELIVERED: "Delivered",
  FAILED: "Failed",
  SKIPPED_NO_CONSENT: "Skipped: no consent",
  SKIPPED_NO_RECIPIENT: "Skipped: no recipient",
  UNCONFIGURED: "Not sent: no provider",
};

export const DISPATCH_STATUS_TONE: Record<string, "neutral" | "warning" | "info" | "success" | "danger"> = {
  QUEUED: "info",
  SENT: "success",
  DELIVERED: "success",
  FAILED: "danger",
  SKIPPED_NO_CONSENT: "neutral",
  SKIPPED_NO_RECIPIENT: "neutral",
  UNCONFIGURED: "warning",
};
