import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm, type RecordField } from "@/components/admin/record-form";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { can, isOwner } from "@/modules/identity/actor";
import { isLimited } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { listPolicies, listPolicyAccounts } from "@/modules/policies/policy.service";
import { MANAGE_PERMISSION, POLICY_STATUS } from "@/modules/policies/rules";
import { VAT_ROUNDING_MODES } from "@/modules/purchasing/vat-rounding";
import { changePolicyAction, savePolicyAction } from "./actions";

export const metadata: Metadata = { title: "Policies" };

type Policy = NonNullable<Awaited<ReturnType<typeof listPolicies>>>[number];
type Option = { value: string; label: string };

const NOT_CHOSEN: Option = { value: "", label: "Not decided" };
const YES_NO: Option[] = [{ value: "YES", label: "Yes" }, { value: "NO", label: "No" }];
const ROUNDING: Record<(typeof VAT_ROUNDING_MODES)[number], string> = { HALF_UP: "Nearest, halves up", FLOOR: "Always down", CEILING: "Always up" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Fields start empty or with what was saved: no value is suggested. */
function fieldsOf(policy: Policy, accounts: { id: string; code: string; name: string }[]): RecordField[] {
  const value = (name: string) => policy.config[name] ?? "";
  const select = (name: string, label: string, options: Option[], hint?: string): RecordField => ({ kind: "select", name, label, options: [NOT_CHOSEN, ...options], defaultValue: value(name), hint });
  const text = (name: string, label: string, hint?: string): RecordField => ({ kind: "text", name, label, defaultValue: value(name), hint, inputMode: "decimal", maxLength: 20 });
  const start: RecordField = { kind: "date", name: "effectiveFrom", label: "Starts on", defaultValue: value("effectiveFrom") };
  switch (policy.key) {
    case "purchase_vat":
      return [
        start,
        select("priceMode", "Supplier prices", [{ value: "EXCLUSIVE", label: "Exclude VAT" }, { value: "INCLUSIVE", label: "Include VAT" }]),
        text("rate", "VAT rate (%)"),
        select("treatment", "Can it be recovered?", [{ value: "RECOVERABLE", label: "Recoverable" }, { value: "NON_RECOVERABLE", label: "Not recoverable" }, { value: "PARTIAL", label: "Partly recoverable" }]),
        text("recoverable", "Recoverable share (%)", "Only when it is partly recoverable."),
        select("rounding", "Rounding", VAT_ROUNDING_MODES.map((m) => ({ value: m, label: ROUNDING[m] }))),
        select("scope", "Applies to", [{ value: "ALL_PURCHASES", label: "All purchase orders" }]),
      ];
    case "payroll":
      return [
        start,
        select("salaryBasis", "Salary basis", [{ value: "MONTHLY", label: "Monthly" }, { value: "DAILY", label: "Daily" }, { value: "HOURLY", label: "Hourly" }]),
        select("overtime", "Overtime", [{ value: "NOT_PAID", label: "Not paid" }, { value: "FIXED_AMOUNT", label: "Fixed amount per hour" }, { value: "MULTIPLE_OF_HOURLY", label: "Multiple of the hourly rate" }]),
        text("overtimeValue", "Overtime amount or multiple", "Only when overtime is paid."),
        select("deductions", "Deductions", YES_NO),
        { kind: "text", name: "deductionTypes", label: "Kinds of deduction", defaultValue: value("deductionTypes"), hint: "Separate with commas.", maxLength: 500 },
      ];
    case "leave":
      return [
        start,
        text("annualDays", "Annual leave (days a year)"),
        text("sickDays", "Sick leave (days a year)"),
        select("accrual", "Earned", [{ value: "MONTHLY", label: "Monthly" }, { value: "YEARLY", label: "Yearly" }]),
        select("yearStartsIn", "Leave year starts in", MONTHS.map((label, i) => ({ value: String(i + 1), label }))),
        select("newJoiners", "New joiners get", [{ value: "PRORATED", label: "A share of the year" }, { value: "FULL_ENTITLEMENT", label: "The full year" }]),
        select("dayCount", "Days are counted as", [{ value: "CALENDAR_DAYS", label: "Calendar days" }]),
        select("carryForward", "Carry unused days forward", YES_NO),
        text("maxCarryForward", "Most days carried forward", "Only when days are carried forward."),
        select("negativeBalance", "Balance may go below zero", YES_NO),
        select("approval", "Approval", [{ value: "REQUIRED", label: "Required" }, { value: "NOT_REQUIRED", label: "Not required" }]),
      ];
    case "support_sla":
      return [
        start,
        text("urgent", "Urgent (hours)"),
        text("high", "High (hours)"),
        text("normal", "Normal (hours)"),
        text("low", "Low (hours)", "Whole hours, 1 to 720. A higher priority cannot have more time than a lower one."),
      ];
    default: {
      const options = accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }));
      return [start, select("debitAccountId", "Debit account", options), select("creditAccountId", "Credit account", options)];
    }
  }
}

function PolicyCard({ policy, accounts, owner }: { policy: Policy; accounts: { id: string; code: string; name: string }[]; owner: boolean }) {
  const status = POLICY_STATUS[policy.status];
  const key: { kind: "hidden"; name: string; value: string } = { kind: "hidden", name: "key", value: policy.key };
  const version: { kind: "hidden"; name: string; value: string } = { kind: "hidden", name: "version", value: String(policy.version) };
  const op = (value: string) => [key, version, { kind: "hidden" as const, name: "op", value }];
  const history = [
    policy.updatedAt ? `Saved ${formatDateTime(policy.updatedAt)} by ${policy.updatedBy ?? "the system"}` : "Never saved",
    policy.validatedAt ? `validated ${formatDateTime(policy.validatedAt)} by ${policy.validatedBy}` : null,
    policy.activatedAt ? `last switched on ${formatDateTime(policy.activatedAt)} by ${policy.activatedBy}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{policy.label} <Badge tone={status.tone}>{status.label}</Badge></CardTitle>
        <CardDescription>{history}</CardDescription>
      </CardHeader>
      <div className="space-y-4 px-5 pb-5">
        {policy.pending ? <Alert tone="warning">{policy.pending}</Alert> : null}
        {policy.canEdit ? (
          <>
            <RecordForm idPrefix={policy.key.replace(".", "-")} action={savePolicyAction} fields={[key, version, ...fieldsOf(policy, accounts)]} columns={2} submitLabel="Save" collapsedLabel={policy.updatedAt ? "Edit" : "Configure"} variant="outline" />
            <div className="flex flex-wrap gap-2">
              {policy.status === "VALIDATION_REQUIRED" ? <ActionForm action={changePolicyAction} submitLabel="Validate" variant="outline" fields={op("validate")} /> : null}
              {owner && !policy.pending && (policy.status === "CONFIGURED" || policy.status === "DISABLED") ? <ActionForm action={changePolicyAction} submitLabel="Switch on" variant="outline" fields={op("activate")} /> : null}
              {policy.status === "ACTIVE" ? <ActionForm action={changePolicyAction} submitLabel="Switch off" variant="outline" fields={op("disable")} /> : null}
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Changing it needs the settings.manage permission and {MANAGE_PERMISSION[policy.area]}.</p>
        )}
      </div>
    </Card>
  );
}

async function Policies() {
  const actor = await requireStaff();
  if (!can(actor, "settings.view")) return <AccessDenied permission="settings.view" />;
  const header = <AdminPageHeader title="Policies" description="Rules the owner decides. Nothing has a preset value, and saving or validating never switches a policy on." actions={<Link href="/admin/settings/integrations" className="text-sm underline">Outside services</Link>} />;
  if (await isLimited(actor)) return <>{header}<Alert tone="info">Policies cover the whole business, so they are not shown to staff whose account is limited to part of it.</Alert></>;
  const [policies, accounts] = await Promise.all([listPolicies(actor), listPolicyAccounts(actor)]);
  return (
    <>
      {header}
      {policies === null ? (
        <Alert tone="info">Policies are not available until the pending database migration is applied.</Alert>
      ) : (
        <div className="grid gap-6 xl:grid-cols-2">
          {policies.map((p) => <PolicyCard key={p.key} policy={p} accounts={accounts} owner={isOwner(actor)} />)}
        </div>
      )}
      <Link href="/admin/settings" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Settings</Link>
    </>
  );
}

export default function PoliciesPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Policies />
    </Suspense>
  );
}
