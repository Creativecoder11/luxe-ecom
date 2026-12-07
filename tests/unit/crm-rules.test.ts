import { describe, expect, it } from "vitest";
import {
  callOutcomePlan,
  canMoveLead,
  canMoveTask,
  canMoveTicket,
  maskEmail,
  MAX_UNREACHED_ATTEMPTS,
  mergeTimeline,
  nextLeadStages,
  normalizeIdentity,
  queueState,
  slaDueAt,
  slaState,
  sortQueue,
  taskDueState,
  ticketStatusAfterMessage,
  type QueueEntryInput,
} from "@/modules/crm/rules";

describe("lead lifecycle (SRS §9)", () => {
  it("moves forward through the open stages and closes as WON or LOST", () => {
    expect(nextLeadStages("NEW")).toEqual(["CONTACTED", "QUALIFIED", "LOST"]);
    expect(nextLeadStages("CONTACTED")).toEqual(["QUALIFIED", "WON", "LOST"]);
    expect(canMoveLead("QUALIFIED", "WON")).toBe(true);
  });
  it("never moves backwards or out of a closed stage", () => {
    expect(canMoveLead("QUALIFIED", "NEW")).toBe(false);
    expect(canMoveLead("NEW", "WON")).toBe(false);
    expect(nextLeadStages("WON")).toEqual([]);
    expect(nextLeadStages("LOST")).toEqual([]);
  });
});

describe("follow-up tasks", () => {
  it("follows OPEN → IN_PROGRESS → COMPLETED / CANCELLED", () => {
    expect(canMoveTask("OPEN", "IN_PROGRESS")).toBe(true);
    expect(canMoveTask("IN_PROGRESS", "COMPLETED")).toBe(true);
    expect(canMoveTask("COMPLETED", "OPEN")).toBe(false);
    expect(canMoveTask("CANCELLED", "IN_PROGRESS")).toBe(false);
  });
  it("computes the in-app reminder state in Dhaka time", () => {
    const now = new Date("2026-11-25T10:00:00+06:00");
    expect(taskDueState("OPEN", new Date("2026-11-25T09:00:00+06:00"), now)).toBe("overdue");
    expect(taskDueState("OPEN", new Date("2026-11-25T23:30:00+06:00"), now)).toBe("today");
    expect(taskDueState("IN_PROGRESS", new Date("2026-11-26T00:30:00+06:00"), now)).toBe("upcoming");
    expect(taskDueState("COMPLETED", new Date("2026-11-20T00:00:00+06:00"), now)).toBe("done");
  });
});

describe("tickets and SLA", () => {
  const created = new Date("2026-11-25T08:00:00Z");
  it("sets the first-response deadline from the priority", () => {
    expect(slaDueAt("URGENT", created).toISOString()).toBe("2026-11-25T12:00:00.000Z");
    expect(slaDueAt("NORMAL", created).toISOString()).toBe("2026-11-26T08:00:00.000Z");
    expect(slaDueAt("LOW", created).toISOString()).toBe("2026-11-28T08:00:00.000Z");
  });
  it("reports met, missed, breached, due soon and on track", () => {
    const due = new Date("2026-11-25T12:00:00Z");
    expect(slaState({ slaDueAt: due, firstResponseAt: new Date("2026-11-25T11:00:00Z"), status: "OPEN" })).toBe("met");
    expect(slaState({ slaDueAt: due, firstResponseAt: new Date("2026-11-25T13:00:00Z"), status: "OPEN" })).toBe("missed");
    expect(slaState({ slaDueAt: due, firstResponseAt: null, status: "OPEN" }, new Date("2026-11-25T12:01:00Z"))).toBe("breached");
    expect(slaState({ slaDueAt: due, firstResponseAt: null, status: "OPEN" }, new Date("2026-11-25T11:00:00Z"))).toBe("due_soon");
    expect(slaState({ slaDueAt: due, firstResponseAt: null, status: "OPEN" }, new Date("2026-11-25T08:00:00Z"))).toBe("on_track");
    expect(slaState({ slaDueAt: due, firstResponseAt: null, status: "CLOSED" })).toBe("not_applicable");
  });
  it("reopens on a customer reply and can wait on the customer after a staff reply", () => {
    expect(ticketStatusAfterMessage("PENDING_CUSTOMER", "CUSTOMER", false, false)).toBe("OPEN");
    expect(ticketStatusAfterMessage("RESOLVED", "CUSTOMER", false, false)).toBe("OPEN");
    expect(ticketStatusAfterMessage("OPEN", "STAFF", false, true)).toBe("PENDING_CUSTOMER");
    expect(ticketStatusAfterMessage("OPEN", "STAFF", true, true)).toBe("OPEN");
    expect(ticketStatusAfterMessage("CLOSED", "CUSTOMER", false, false)).toBe("CLOSED");
  });
  it("only allows listed ticket transitions", () => {
    expect(canMoveTicket("OPEN", "RESOLVED")).toBe(true);
    expect(canMoveTicket("RESOLVED", "OPEN")).toBe(true);
    expect(canMoveTicket("CLOSED", "OPEN")).toBe(false);
  });
});

describe("calls and the confirmation queue (WP5.3)", () => {
  it("confirms only a pending order on CONFIRMED, and never cancels automatically", () => {
    expect(callOutcomePlan("CONFIRMED", true)).toEqual({ confirmOrder: true, suggestCancel: false, needsCallbackTime: false });
    expect(callOutcomePlan("CONFIRMED", false).confirmOrder).toBe(false);
    expect(callOutcomePlan("CANCEL_REQUESTED", true).suggestCancel).toBe(true);
    expect(callOutcomePlan("CALL_BACK", true).needsCallbackTime).toBe(true);
  });

  const now = new Date("2026-11-25T12:00:00Z");
  const base: QueueEntryInput = { orderId: "a", placedAt: new Date("2026-11-25T08:00:00Z"), attempts: 0, unreached: 0, lastCallAt: null, lastDisposition: null, callbackAt: null };

  it("waits an hour after an unanswered call, honours callbacks, escalates after repeated misses", () => {
    expect(queueState(base, now).state).toBe("due");
    expect(queueState({ ...base, attempts: 1, unreached: 1, lastDisposition: "NO_ANSWER", lastCallAt: new Date("2026-11-25T11:30:00Z") }, now).state).toBe("waiting");
    expect(queueState({ ...base, attempts: 1, unreached: 1, lastDisposition: "BUSY", lastCallAt: new Date("2026-11-25T10:30:00Z") }, now).state).toBe("due");
    expect(queueState({ ...base, attempts: 1, lastDisposition: "CALL_BACK", lastCallAt: now, callbackAt: new Date("2026-11-25T15:00:00Z") }, now).state).toBe("callback");
    expect(queueState({ ...base, attempts: MAX_UNREACHED_ATTEMPTS, unreached: MAX_UNREACHED_ATTEMPTS, lastDisposition: "SWITCHED_OFF", lastCallAt: now }, now).state).toBe("needs_decision");
  });

  it("orders the work: decisions, due (oldest first), callbacks, waiting", () => {
    const sorted = sortQueue(
      [
        { ...base, orderId: "waiting", unreached: 1, attempts: 1, lastDisposition: "NO_ANSWER", lastCallAt: new Date("2026-11-25T11:50:00Z") },
        { ...base, orderId: "due-new", placedAt: new Date("2026-11-25T11:00:00Z") },
        { ...base, orderId: "decide", unreached: 3, attempts: 3, lastDisposition: "NO_ANSWER", lastCallAt: now },
        { ...base, orderId: "due-old", placedAt: new Date("2026-11-25T07:00:00Z") },
      ],
      now,
    );
    expect(sorted.map((s) => s.orderId)).toEqual(["decide", "due-old", "due-new", "waiting"]);
  });
});

describe("identities (FR-CRM-01)", () => {
  it("normalizes phones, emails and Facebook profiles so duplicates collide", () => {
    expect(normalizeIdentity("PHONE", "01712-345678")).toEqual({ ok: true, value: "+8801712345678" });
    expect(normalizeIdentity("EMAIL", "  Rahim@Example.COM ")).toEqual({ ok: true, value: "rahim@example.com" });
    expect(normalizeIdentity("FACEBOOK", "https://www.facebook.com/Rahim.Store/?ref=x")).toEqual({ ok: true, value: "rahim.store" });
    expect(normalizeIdentity("FACEBOOK", "https://m.facebook.com/rahim.store")).toEqual({ ok: true, value: "rahim.store" });
    // Links pasted without the scheme normalize to the same value (duplicate detection relies on it).
    for (const v of ["facebook.com/Rahim.Store/", "www.facebook.com/rahim.store", "m.facebook.com/rahim.store", "fb.com/rahim.store", "rahim.store"]) {
      expect(normalizeIdentity("FACEBOOK", v)).toEqual({ ok: true, value: "rahim.store" });
    }
  });
  it("rejects invalid values", () => {
    expect(normalizeIdentity("PHONE", "12345").ok).toBe(false);
    expect(normalizeIdentity("EMAIL", "not-an-email").ok).toBe(false);
    expect(normalizeIdentity("FACEBOOK", "https://facebook.com/profile.php?id=1").ok).toBe(false);
    expect(normalizeIdentity("FACEBOOK", "  ").ok).toBe(false);
  });
  it("masks emails for staff without customers.pii", () => {
    expect(maskEmail("rahim@example.com")).toBe("r•••@example.com");
    expect(maskEmail("broken")).toBe("•••");
  });
});

describe("timeline", () => {
  it("merges sources newest first and caps the length", () => {
    const t = (iso: string, title: string) => ({ at: new Date(iso), kind: "note" as const, title });
    const merged = mergeTimeline([[t("2026-11-01T00:00:00Z", "a"), t("2026-11-03T00:00:00Z", "c")], [t("2026-11-02T00:00:00Z", "b")]]);
    expect(merged.map((e) => e.title)).toEqual(["c", "b", "a"]);
    expect(mergeTimeline([[t("2026-11-01T00:00:00Z", "x"), t("2026-11-01T00:00:00Z", "y")]], 1).map((e) => e.title)).toEqual(["x"]);
  });
});
