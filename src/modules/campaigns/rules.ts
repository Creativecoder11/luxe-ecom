/**
 * Campaign rules (PRD §11, FR-MSG-02): lifecycle, audience criteria and message text. Pure and
 * client-safe. SMS and email only: no voice provider exists, so automatic calls are not offered (D-061).
 */
import { z } from "zod";
import { isDistrictCode } from "@/lib/bd-geo";
import { placeholdersIn, renderTemplate } from "@/modules/messaging/templates";

export type CampaignState = "DRAFT" | "SCHEDULED" | "RUNNING" | "COMPLETED" | "CANCELLED";
export type CampaignChannel = "SMS" | "EMAIL";

const TRANSITIONS: Readonly<Record<CampaignState, readonly CampaignState[]>> = {
  DRAFT: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["DRAFT", "RUNNING", "CANCELLED"],
  RUNNING: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canMoveCampaign(from: CampaignState, to: CampaignState): boolean {
  return TRANSITIONS[from].includes(to);
}

export const CAMPAIGN_STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", SCHEDULED: "Scheduled", RUNNING: "Sending", COMPLETED: "Completed", CANCELLED: "Cancelled" };
export const CAMPAIGN_STATUS_TONE: Record<string, "neutral" | "info" | "warning" | "success" | "danger"> = { DRAFT: "neutral", SCHEDULED: "info", RUNNING: "warning", COMPLETED: "success", CANCELLED: "danger" };

/** Dispatch "event" of campaign messages, and their dedup key: one message per customer and channel, ever. */
export const CAMPAIGN_EVENT = "campaign";

export function campaignDedupKey(campaignId: string, customerId: string, channel: CampaignChannel): string {
  return `campaign:${campaignId}:${customerId}:${channel}`;
}

// ── Audience ───────────────────────────────────────────────────────────────

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "Enter a date");

/** Every criterion is optional and they all must match. Only data the shop already holds. */
export const segmentSchema = z
  .strictObject({
    customerType: z.enum(["RETAIL", "WHOLESALE"]).optional(),
    /** Any of these tags. */
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    /** Any of these districts, from saved addresses or orders. */
    districts: z.array(z.string().refine(isDistrictCode, "Choose a district")).max(64).optional(),
    orderedSince: day.optional(),
    notOrderedSince: day.optional(),
    minOrders: z.coerce.number().int("Whole number").min(1, "At least 1").max(10_000).optional(),
    maxOrders: z.coerce.number().int("Whole number").min(0).max(10_000).optional(),
  })
  .refine((s) => s.minOrders === undefined || s.maxOrders === undefined || s.minOrders <= s.maxOrders, { path: ["maxOrders"], message: "Must not be below the minimum" });

export type Segment = z.infer<typeof segmentSchema>;

/** A stored segment that no longer validates is refused, never widened to "everyone". */
export function parseSegment(value: unknown): Segment | null {
  const parsed = segmentSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function describeSegment(s: Segment, districtName: (code: string) => string): string[] {
  const out: string[] = [];
  if (s.customerType) out.push(s.customerType === "RETAIL" ? "Retail customers" : "Wholesale customers");
  if (s.tags?.length) out.push(`Tagged ${s.tags.join(" or ")}`);
  if (s.districts?.length) out.push(`In ${s.districts.map(districtName).join(" or ")}`);
  if (s.orderedSince) out.push(`Ordered on or after ${s.orderedSince}`);
  if (s.notOrderedSince) out.push(`No order on or after ${s.notOrderedSince}`);
  if (s.minOrders !== undefined) out.push(`At least ${s.minOrders} order(s)`);
  if (s.maxOrders !== undefined) out.push(`At most ${s.maxOrders} order(s)`);
  return out.length ? out : ["All customers"];
}

/** Start of a business day (Asia/Dhaka). */
export function dhakaDayStart(value: string): Date {
  return new Date(`${value}T00:00:00+06:00`);
}

// ── Message ────────────────────────────────────────────────────────────────

export const CAMPAIGN_PLACEHOLDERS = ["customerName", "storeName"] as const;
/** The opt-out line is added to this text. */
export const SMS_BODY_MAX = 320;

export const campaignSchema = z
  .object({
    name: z.string().trim().min(3, "Name the campaign").max(80),
    channel: z.enum(["SMS", "EMAIL"]),
    subject: z.string().trim().max(150).optional().default(""),
    body: z.string().trim().min(10, "Write the message").max(4000),
    segment: segmentSchema,
  })
  .superRefine((c, ctx) => {
    if (c.channel === "EMAIL" && !c.subject) ctx.addIssue({ code: "custom", path: ["subject"], message: "Enter a subject" });
    if (c.channel === "SMS" && c.body.length > SMS_BODY_MAX) ctx.addIssue({ code: "custom", path: ["body"], message: `Keep SMS to ${SMS_BODY_MAX} characters; the opt-out line is added to it` });
    const unknown = placeholdersIn(`${c.subject} ${c.body}`).filter((p) => !(CAMPAIGN_PLACEHOLDERS as readonly string[]).includes(p));
    if (unknown.length) ctx.addIssue({ code: "custom", path: ["body"], message: `Unknown placeholder(s): ${unknown.map((p) => `{{${p}}}`).join(", ")}` });
  });

/** The message with placeholders filled and the opt-out line every marketing message carries. */
export function renderCampaign(c: { channel: CampaignChannel; subject: string | null; body: string }, vars: { customerName: string; storeName: string }, optOutUrl: string): { subject: string | null; body: string } {
  const body = renderTemplate(c.body, vars);
  const optOut = c.channel === "SMS" ? `\nStop these SMS: ${optOutUrl}` : `\n\nYou get this email because you agreed to marketing messages from ${vars.storeName}. Unsubscribe: ${optOutUrl}`;
  return { subject: c.channel === "EMAIL" && c.subject ? renderTemplate(c.subject, vars) : null, body: body + optOut };
}
