/**
 * CRM and call-center rules (Gate 5). Pure, so every lifecycle and calculation is unit-tested.
 *
 * Lifecycles (SRS §9): lead NEW → CONTACTED → QUALIFIED → WON / LOST;
 * task OPEN → IN_PROGRESS → COMPLETED / CANCELLED. Tickets: OPEN ⇄ PENDING_CUSTOMER → RESOLVED → CLOSED
 * (a customer reply reopens a pending or resolved ticket).
 */
import type {
  CallDisposition,
  IdentityType,
  LeadStage,
  TaskStatus,
  TicketPriority,
  TicketStatus,
} from "@/generated/prisma/enums";
import { normalizeBdMobile } from "@/lib/phone";

// ── Leads ──────────────────────────────────────────────────────────────────

const OPEN_LEAD_ORDER: readonly LeadStage[] = ["NEW", "CONTACTED", "QUALIFIED"];

/** Forward through the open stages, WON once contact was made, LOST from any open stage. */
export function canMoveLead(from: LeadStage, to: LeadStage): boolean {
  if (from === to || from === "WON" || from === "LOST") return false;
  if (to === "LOST") return true;
  if (to === "WON") return from !== "NEW";
  return OPEN_LEAD_ORDER.indexOf(to) > OPEN_LEAD_ORDER.indexOf(from);
}

export function nextLeadStages(from: LeadStage): LeadStage[] {
  return (["NEW", "CONTACTED", "QUALIFIED", "WON", "LOST"] as LeadStage[]).filter((to) => canMoveLead(from, to));
}

export const isLeadOpen = (s: LeadStage) => s !== "WON" && s !== "LOST";

// ── Follow-up tasks ────────────────────────────────────────────────────────

const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  OPEN: ["IN_PROGRESS", "COMPLETED", "CANCELLED"],
  IN_PROGRESS: ["OPEN", "COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canMoveTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export const isTaskOpen = (s: TaskStatus) => s === "OPEN" || s === "IN_PROGRESS";

/** In-app reminder state (no messages are sent until Gate 6). Day boundaries in Asia/Dhaka. */
export function taskDueState(status: TaskStatus, dueAt: Date, now = new Date()): "overdue" | "today" | "upcoming" | "done" {
  if (!isTaskOpen(status)) return "done";
  if (dueAt.getTime() < now.getTime()) return "overdue";
  const day = (d: Date) => new Date(d.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);
  return day(dueAt) === day(now) ? "today" : "upcoming";
}

// ── Tickets and SLA ────────────────────────────────────────────────────────

const TICKET_TRANSITIONS: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  OPEN: ["PENDING_CUSTOMER", "RESOLVED", "CLOSED"],
  PENDING_CUSTOMER: ["OPEN", "RESOLVED", "CLOSED"],
  RESOLVED: ["OPEN", "CLOSED"],
  CLOSED: [],
};

export function canMoveTicket(from: TicketStatus, to: TicketStatus): boolean {
  return TICKET_TRANSITIONS[from].includes(to);
}

export const isTicketOpen = (s: TicketStatus) => s === "OPEN" || s === "PENDING_CUSTOMER";

export type SlaHours = Readonly<Record<TicketPriority, number>>;

/** Hours until the first staff reply is due (D-044). Defaults; SUPPORT_SLA_HOURS changes them. */
export const SLA_FIRST_RESPONSE_HOURS: SlaHours = { URGENT: 4, HIGH: 8, NORMAL: 24, LOW: 72 };

/**
 * Reads "urgent=2,high=6,normal=12,low=48". Whole hours from 1 to 720; a priority left out keeps its default.
 * A value that is wrong, or that answers a higher priority later than a lower one, is refused as a whole.
 */
export function parseSlaHours(raw: string | undefined): { hours: SlaHours; problem: string | null } {
  const defaults = { hours: SLA_FIRST_RESPONSE_HOURS, problem: null };
  if (!raw?.trim()) return defaults;
  const hours: Record<TicketPriority, number> = { ...SLA_FIRST_RESPONSE_HOURS };
  for (const part of raw.split(",")) {
    const match = /^\s*(urgent|high|normal|low)\s*=\s*(\d{1,3})\s*$/i.exec(part);
    const value = Number(match?.[2]);
    if (!match || value < 1 || value > 720) return { ...defaults, problem: "SUPPORT_SLA_HOURS is not valid, so the default hours are used." };
    hours[match[1]!.toUpperCase() as TicketPriority] = value;
  }
  const ordered = hours.URGENT <= hours.HIGH && hours.HIGH <= hours.NORMAL && hours.NORMAL <= hours.LOW;
  return ordered ? { hours, problem: null } : { ...defaults, problem: "SUPPORT_SLA_HOURS gives a higher priority more time than a lower one, so the default hours are used." };
}

export function slaDueAt(priority: TicketPriority, createdAt: Date, hours: SlaHours = SLA_FIRST_RESPONSE_HOURS): Date {
  return new Date(createdAt.getTime() + hours[priority] * 3_600_000);
}

const NEXT_PRIORITY: Readonly<Record<TicketPriority, TicketPriority>> = { LOW: "HIGH", NORMAL: "HIGH", HIGH: "URGENT", URGENT: "URGENT" };

/** An escalated ticket is at least high priority, and urgent when it already was. */
export function escalatedPriority(current: TicketPriority): TicketPriority {
  return NEXT_PRIORITY[current];
}

export type SlaState = "met" | "missed" | "breached" | "due_soon" | "on_track" | "not_applicable";

/** First-response SLA: met/missed once answered; breached/due-soon/on-track while waiting. */
export function slaState(t: { slaDueAt: Date; firstResponseAt: Date | null; status: TicketStatus }, now = new Date()): SlaState {
  if (t.firstResponseAt) return t.firstResponseAt.getTime() <= t.slaDueAt.getTime() ? "met" : "missed";
  if (!isTicketOpen(t.status)) return "not_applicable";
  const left = t.slaDueAt.getTime() - now.getTime();
  if (left < 0) return "breached";
  return left <= 2 * 3_600_000 ? "due_soon" : "on_track";
}

/** Status after a new message: a customer reply reopens the ticket; a staff reply may wait on the customer. */
export function ticketStatusAfterMessage(current: TicketStatus, author: "STAFF" | "CUSTOMER", internal: boolean, waitForCustomer: boolean): TicketStatus {
  if (current === "CLOSED") return current;
  if (author === "CUSTOMER") return current === "PENDING_CUSTOMER" || current === "RESOLVED" ? "OPEN" : current;
  if (internal) return current;
  return waitForCustomer && current === "OPEN" ? "PENDING_CUSTOMER" : current;
}

// ── Calls and the confirmation queue ───────────────────────────────────────

/** Dispositions that count as "we tried but did not reach the customer". */
export const UNREACHED: ReadonlySet<CallDisposition> = new Set(["NO_ANSWER", "BUSY", "SWITCHED_OFF"]);

export interface CallOutcomePlan {
  /** Move the order to CONFIRMED (needs orders.update). */
  confirmOrder: boolean;
  /** Staff should decide on cancelling (the queue offers it; never automatic). */
  suggestCancel: boolean;
  /** A callback follow-up task is required. */
  needsCallbackTime: boolean;
}

export function callOutcomePlan(d: CallDisposition, hasPendingOrder: boolean): CallOutcomePlan {
  return {
    confirmOrder: d === "CONFIRMED" && hasPendingOrder,
    suggestCancel: hasPendingOrder && (d === "CANCEL_REQUESTED" || d === "WRONG_NUMBER"),
    needsCallbackTime: d === "CALL_BACK",
  };
}

/** Minutes to wait before calling an unreached customer again. */
export const RETRY_AFTER_MINUTES = 60;
/** After this many unreached attempts the order is flagged for a decision (cancel or keep trying). */
export const MAX_UNREACHED_ATTEMPTS = 3;

export interface QueueEntryInput {
  orderId: string;
  placedAt: Date;
  attempts: number;
  unreached: number;
  lastCallAt: Date | null;
  lastDisposition: CallDisposition | null;
  callbackAt: Date | null;
}

export type QueueState = "due" | "waiting" | "callback" | "needs_decision";

export function queueState(e: QueueEntryInput, now = new Date()): { state: QueueState; nextCallAt: Date } {
  if (e.unreached >= MAX_UNREACHED_ATTEMPTS && e.lastDisposition && UNREACHED.has(e.lastDisposition)) return { state: "needs_decision", nextCallAt: now };
  if (e.lastDisposition === "CALL_BACK" && e.callbackAt) {
    return e.callbackAt.getTime() > now.getTime() ? { state: "callback", nextCallAt: e.callbackAt } : { state: "due", nextCallAt: e.callbackAt };
  }
  if (e.lastCallAt && e.lastDisposition && UNREACHED.has(e.lastDisposition)) {
    const next = new Date(e.lastCallAt.getTime() + RETRY_AFTER_MINUTES * 60_000);
    return next.getTime() > now.getTime() ? { state: "waiting", nextCallAt: next } : { state: "due", nextCallAt: next };
  }
  return { state: "due", nextCallAt: e.placedAt };
}

const STATE_RANK: Record<QueueState, number> = { needs_decision: 0, due: 1, callback: 2, waiting: 3 };

/** Work order: decisions first, then due calls (oldest first), then scheduled ones by time. */
export function sortQueue<T extends QueueEntryInput>(entries: readonly T[], now = new Date()): (T & { state: QueueState; nextCallAt: Date })[] {
  return entries
    .map((e) => ({ ...e, ...queueState(e, now) }))
    .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.nextCallAt.getTime() - b.nextCallAt.getTime() || a.placedAt.getTime() - b.placedAt.getTime());
}

// ── Identities (FR-CRM-01) ─────────────────────────────────────────────────

/** Normalized identity value, or an error message. */
export function normalizeIdentity(type: IdentityType, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: "Enter a value" };
  if (type === "PHONE") {
    const p = normalizeBdMobile(value);
    return p.ok ? { ok: true, value: p.e164 } : { ok: false, error: "Enter a valid Bangladesh mobile number" };
  }
  if (type === "EMAIL") {
    const email = value.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? { ok: true, value: email } : { ok: false, error: "Enter a valid email" };
  }
  // Facebook: profile URL or numeric/username id; stored lower-case without query string or trailing slash.
  let fb = value.toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");
  // Staff paste links with or without the scheme: "https://www.facebook.com/x", "facebook.com/x", "m.facebook.com/x".
  fb = fb.replace(/^(https?:\/\/)?(www\.|m\.|web\.)?(facebook|fb)\.com\//, "");
  if (fb.startsWith("profile.php")) return { ok: false, error: "Paste the profile link with its id or username" };
  return /^[a-z0-9.]{3,80}$/.test(fb) ? { ok: true, value: fb } : { ok: false, error: "Enter a Facebook profile link or username" };
}

export function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!user || !domain) return "•••";
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** Hides the phone and email in the block the contact form writes above a message (up to the first blank line). */
export function maskContactBlock(body: string): string {
  const end = body.indexOf("\n\n");
  if (end < 0 || !body.startsWith("Name: ")) return body;
  return body.slice(0, end).replace(/^(Phone|Email): .*$/gm, "$1: •••") + body.slice(end);
}

// ── Timeline ───────────────────────────────────────────────────────────────

export type TimelineKind = "customer" | "order" | "order_status" | "return" | "note" | "call" | "ticket" | "task" | "lead" | "consent";

export interface TimelineEvent {
  at: Date;
  kind: TimelineKind;
  title: string;
  detail?: string | null;
  href?: string | null;
}

/** Newest first; stable for equal timestamps (source order kept). Capped to `limit`. */
export function mergeTimeline(groups: readonly (readonly TimelineEvent[])[], limit = 200): TimelineEvent[] {
  return groups
    .flat()
    .map((e, i) => ({ e, i }))
    .sort((a, b) => b.e.at.getTime() - a.e.at.getTime() || a.i - b.i)
    .slice(0, limit)
    .map(({ e }) => e);
}
