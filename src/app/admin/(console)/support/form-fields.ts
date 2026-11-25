import type { ActionField } from "@/components/admin/action-form";
import { DISPOSITION_LABEL } from "@/modules/support/call.service";

/** Default "due" value for task forms: tomorrow 10:00 in Dhaka. */
export function tomorrowAtTen(): string {
  const d = new Date(Date.now() + 6 * 3_600_000 + 86_400_000);
  return `${d.toISOString().slice(0, 10)}T10:00`;
}

const DISPOSITIONS = Object.entries(DISPOSITION_LABEL).map(([value, label]) => ({ value, label }));

/** Fields for logging a call, linked to whatever record the page is about. */
export function callFields(link: { customerId?: string; orderId?: string; ticketId?: string; leadId?: string; askPhone?: boolean; defaultDirection?: "INBOUND" | "OUTBOUND"; confirmation?: boolean }): ActionField[] {
  const dispositions = link.confirmation ? DISPOSITIONS.filter((d) => ["CONFIRMED", "NO_ANSWER", "BUSY", "SWITCHED_OFF", "CALL_BACK", "CANCEL_REQUESTED", "WRONG_NUMBER", "OTHER"].includes(d.value)) : DISPOSITIONS;
  return [
    ...(["customerId", "orderId", "ticketId", "leadId"] as const).filter((k) => link[k]).map((k) => ({ kind: "hidden" as const, name: k, value: link[k]! })),
    ...(link.askPhone ? [{ kind: "tel" as const, name: "phone", label: "Phone number", placeholder: "01712345678", required: true }] : []),
    { kind: "select", name: "direction", label: "Direction", options: [{ value: "OUTBOUND", label: "We called them" }, { value: "INBOUND", label: "They called us" }], defaultValue: link.defaultDirection ?? "OUTBOUND" },
    { kind: "select", name: "disposition", label: "Outcome", options: [{ value: "", label: "Choose…" }, ...dispositions], defaultValue: "", required: true },
    { kind: "datetime-local", name: "callbackAt", label: "Call back at", hint: "Only for “Asked to call back”: adds a follow-up for you." },
    { kind: "number", name: "durationMinutes", label: "Minutes (optional)" },
    { kind: "textarea", name: "summary", label: "What was said", rows: 2, wide: true },
  ];
}

export function taskFields(link: { customerId?: string; orderId?: string; ticketId?: string; leadId?: string }, staff: { id: string; name: string }[], me: string): ActionField[] {
  return [
    ...(["customerId", "orderId", "ticketId", "leadId"] as const).filter((k) => link[k]).map((k) => ({ kind: "hidden" as const, name: k, value: link[k]! })),
    { kind: "text", name: "title", label: "Follow-up", placeholder: "e.g. Ask if the replacement arrived", required: true, wide: true },
    { kind: "select", name: "assigneeId", label: "Assign to", options: staff.map((s) => ({ value: s.id, label: s.id === me ? `${s.name} (me)` : s.name })), defaultValue: me, required: true },
    { kind: "datetime-local", name: "dueAt", label: "Due", defaultValue: tomorrowAtTen(), required: true },
    { kind: "textarea", name: "notes", label: "Notes", rows: 2, wide: true },
  ];
}

/** Badge for the first-response SLA state (rules.ts slaState). */
export const SLA_BADGE = {
  met: { label: "Answered in time", tone: "success" },
  missed: { label: "Answered late", tone: "warning" },
  breached: { label: "Overdue", tone: "danger" },
  due_soon: { label: "Due soon", tone: "warning" },
  on_track: { label: "On track", tone: "neutral" },
  not_applicable: { label: "—", tone: "neutral" },
} as const;
