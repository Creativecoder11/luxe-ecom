import { z } from "zod";
import { isCalendarDay } from "@/lib/calendar-day";
import { VAT_ROUNDING_MODES } from "@/modules/purchasing/vat-rounding";

/**
 * Owner policies (VAT on purchases, payroll, leave, automatic ledger posting). Pure. Nothing here has a default
 * value: a policy says only what someone entered. The engine that would use a policy is named by `pending` while it
 * is not built, and such a policy can be saved and checked but never switched on.
 */
export type PolicyArea = "accounting" | "hr" | "support";
export type PolicyStatus = "UNCONFIGURED" | "VALIDATION_REQUIRED" | "CONFIGURED" | "ACTIVE" | "DISABLED";

export const POLICY_STATUS: Record<PolicyStatus, { label: string; tone: "neutral" | "info" | "success" | "warning" }> = {
  UNCONFIGURED: { label: "Unconfigured", tone: "neutral" },
  VALIDATION_REQUIRED: { label: "Validation required", tone: "warning" },
  CONFIGURED: { label: "Configured", tone: "info" },
  ACTIVE: { label: "Active", tone: "success" },
  DISABLED: { label: "Disabled", tone: "neutral" },
};

export function policyStatus(row: { enabled: boolean; validatedAt: Date | null; activatedAt: Date | null } | null): PolicyStatus {
  if (!row) return "UNCONFIGURED";
  if (row.enabled) return "ACTIVE";
  if (!row.validatedAt) return "VALIDATION_REQUIRED";
  return row.activatedAt ? "DISABLED" : "CONFIGURED";
}

/** Percent as typed ("7.5") in basis points. */
const percent = (label: string) =>
  z.string().trim().min(1, `Enter ${label}`).transform((v, ctx) => {
    const bp = /^\d{1,3}(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : -1;
    if (bp < 0 || bp > 10_000) {
      ctx.addIssue({ code: "custom", message: "Enter a percentage from 0 to 100" });
      return z.NEVER;
    }
    return bp;
  });
const days = z.string().trim().min(1, "Enter a number of days").regex(/^\d{1,3}(\.\d{1,2})?$/, "Enter days like 10 or 10.5");
const day = z.string().trim().min(1, "Choose the date it starts").refine(isCalendarDay, "Enter a valid date");
const choice = <const T extends readonly [string, ...string[]]>(values: T, message = "Choose one") => z.enum(values, message);
const YES_NO = ["YES", "NO"] as const;

const purchaseVat = z
  .object({
    effectiveFrom: day,
    priceMode: choice(["EXCLUSIVE", "INCLUSIVE"]),
    rate: percent("the rate"),
    treatment: choice(["RECOVERABLE", "NON_RECOVERABLE", "PARTIAL"]),
    recoverable: z.string().trim().optional().default(""),
    rounding: choice(VAT_ROUNDING_MODES),
    scope: choice(["ALL_PURCHASES"]),
  })
  .superRefine((v, ctx) => {
    if (v.treatment === "PARTIAL" && !(/^\d{1,2}(\.\d{1,2})?$/.test(v.recoverable) && Number(v.recoverable) > 0)) ctx.addIssue({ code: "custom", path: ["recoverable"], message: "Enter the recoverable share, above 0 and below 100" });
    if (v.treatment !== "PARTIAL" && v.recoverable) ctx.addIssue({ code: "custom", path: ["recoverable"], message: "Only for partly recoverable VAT" });
  });

const payroll = z
  .object({
    effectiveFrom: day,
    salaryBasis: choice(["MONTHLY", "DAILY", "HOURLY"]),
    overtime: choice(["NOT_PAID", "FIXED_AMOUNT", "MULTIPLE_OF_HOURLY"]),
    overtimeValue: z.string().trim().optional().default(""),
    deductions: choice(YES_NO),
    deductionTypes: z.string().trim().max(500).optional().default(""),
  })
  .superRefine((v, ctx) => {
    const value = /^\d{1,7}(\.\d{1,2})?$/.test(v.overtimeValue) && Number(v.overtimeValue) > 0;
    if (v.overtime !== "NOT_PAID" && !value) ctx.addIssue({ code: "custom", path: ["overtimeValue"], message: "Enter an amount or multiple above 0" });
    if (v.overtime === "NOT_PAID" && v.overtimeValue) ctx.addIssue({ code: "custom", path: ["overtimeValue"], message: "Only when overtime is paid" });
    if (v.deductions === "YES" && !v.deductionTypes) ctx.addIssue({ code: "custom", path: ["deductionTypes"], message: "List the kinds of deduction" });
  });

const leave = z
  .object({
    effectiveFrom: day,
    annualDays: days,
    sickDays: days,
    accrual: choice(["MONTHLY", "YEARLY"]),
    yearStartsIn: z.string().regex(/^([1-9]|1[0-2])$/, "Choose the month"),
    newJoiners: choice(["PRORATED", "FULL_ENTITLEMENT"]),
    dayCount: choice(["CALENDAR_DAYS"]),
    carryForward: choice(YES_NO),
    maxCarryForward: z.string().trim().optional().default(""),
    negativeBalance: choice(YES_NO),
    approval: choice(["REQUIRED", "NOT_REQUIRED"]),
  })
  .superRefine((v, ctx) => {
    if (v.carryForward === "YES" && !/^\d{1,3}(\.\d{1,2})?$/.test(v.maxCarryForward)) ctx.addIssue({ code: "custom", path: ["maxCarryForward"], message: "Enter the most days carried forward" });
    if (v.carryForward === "NO" && v.maxCarryForward) ctx.addIssue({ code: "custom", path: ["maxCarryForward"], message: "Only when days are carried forward" });
  });

/** Whole hours from 1 to 720, as typed. */
const slaHoursField = (label: string) => z.string().trim().min(1, `Enter the hours for ${label}`).regex(/^\d{1,3}$/, "Enter whole hours").refine((v) => Number(v) >= 1 && Number(v) <= 720, "Enter 1 to 720 hours");

/** P10.4: first-reply targets per ticket priority (D-044 gives the defaults used while this is off). */
const supportSla = z
  .object({ effectiveFrom: day, urgent: slaHoursField("urgent"), high: slaHoursField("high"), normal: slaHoursField("normal"), low: slaHoursField("low") })
  .superRefine((v, ctx) => {
    const [u, h, n, l] = [v.urgent, v.high, v.normal, v.low].map(Number) as [number, number, number, number];
    if (h < u) ctx.addIssue({ code: "custom", path: ["high"], message: "High cannot have less time than urgent" });
    if (n < h) ctx.addIssue({ code: "custom", path: ["normal"], message: "Normal cannot have less time than high" });
    if (l < n) ctx.addIssue({ code: "custom", path: ["low"], message: "Low cannot have less time than normal" });
  });

/** The hours of a saved support SLA policy, or null when its values are not usable. */
export function supportSlaHours(config: unknown): { URGENT: number; HIGH: number; NORMAL: number; LOW: number } | null {
  const parsed = supportSla.safeParse(config);
  if (!parsed.success) return null;
  return { URGENT: Number(parsed.data.urgent), HIGH: Number(parsed.data.high), NORMAL: Number(parsed.data.normal), LOW: Number(parsed.data.low) };
}

const ledger = z.object({ effectiveFrom: day, debitAccountId: z.string().trim().min(1, "Choose the debit account"), creditAccountId: z.string().trim().min(1, "Choose the credit account") });

export const LEDGER_POLICIES = {
  "ledger.stock_write_off": "Stock write-offs",
  "ledger.till_difference": "Till differences",
  "ledger.landed_cost": "Landed costs",
  "ledger.production_overhead": "Production overhead",
  "ledger.commission": "Sales commissions",
  "ledger.courier_charge": "Courier charges",
  "ledger.wholesale_adjustment": "Wholesale adjustments",
} as const;
export type LedgerPolicyKey = keyof typeof LEDGER_POLICIES;

export type PolicyKey = "purchase_vat" | "payroll" | "leave" | "support_sla" | LedgerPolicyKey;

interface PolicyDefinition {
  label: string;
  area: PolicyArea;
  module: string;
  schema: z.ZodType<Record<string, unknown> & { effectiveFrom: string }>;
  /** Why it cannot be switched on yet; null once the calculation exists. */
  pending: string | null;
}


/** Courier charges are already posted with COD remittance statements; a posting of its own would count them twice. */
const COURIER_CHARGES_POSTED = "Courier charges are already posted with COD remittance statements (courier charges mapping), so this policy cannot be switched on: it would count them twice.";

// Postings by policy are built in accounting/posting.service.ts (D-073); they run only once validated and switched on.
const ledgerPolicy = (label: string, key: string): PolicyDefinition => ({ label: `Automatic posting: ${label}`, area: "accounting", module: "accounts", schema: ledger, pending: key === "ledger.courier_charge" ? COURIER_CHARGES_POSTED : null });

export const POLICIES: Record<PolicyKey, PolicyDefinition> = {
  // Recorded on goods receipts by purchasing/purchase-vat.rules.ts (D-072).
  purchase_vat: { label: "VAT on purchases", area: "accounting", module: "payables", schema: purchaseVat, pending: null },
  // D-076: payroll is outside Release 1 (PRD §4); its form records the owner's terms only.
  payroll: { label: "Payroll", area: "hr", module: "hr", schema: payroll, pending: "Payroll is outside Release 1 (PRD §4, D-076). Its terms can be recorded, but no pay is calculated and it cannot be switched on." },
  // Balances are calculated by hr/leave-balance.rules.ts (D-075).
  leave: { label: "Leave", area: "hr", module: "hr", schema: leave, pending: null },
  // The deadline calculation exists (crm/rules.ts slaDueAt); while this is off, D-044's hours or SUPPORT_SLA_HOURS apply.
  support_sla: { label: "Ticket first-reply targets", area: "support", module: "support", schema: supportSla, pending: null },
  ...(Object.fromEntries(Object.entries(LEDGER_POLICIES).map(([key, label]) => [key, ledgerPolicy(label, key)])) as Record<LedgerPolicyKey, PolicyDefinition>),
};

export const POLICY_KEYS = Object.keys(POLICIES) as PolicyKey[];
export const isPolicyKey = (value: string): value is PolicyKey => Object.hasOwn(POLICIES, value);
export const isLedgerPolicy = (key: string): key is LedgerPolicyKey => Object.hasOwn(LEDGER_POLICIES, key);

export const MANAGE_PERMISSION = { accounting: "accounting.manage", hr: "hr.manage", support: "support.manage" } as const;
