"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { cancelRequest, createChain, createDelegation, createRequest, revokeDelegation, setChainActive, updateChain } from "@/modules/approvals/approvals.service";
import { applyRequest, decideAndApply, requestRecordApproval } from "@/modules/approvals/records.service";
import { requireStaff } from "@/modules/identity/session";

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const keep = (result: ActionResult, form: FormData): ActionResult => keepValues(result, form, [...form.keys()].filter((k) => !k.startsWith("$")));

export async function saveChainAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "chainId");
  const result = await runAction(async () => {
    const payload = form.get("payload");
    if (typeof payload !== "string") throw new ValidationError("The form data was incomplete.");
    const input: unknown = JSON.parse(payload);
    if (!id) return (await createChain(actor, input)).id;
    await updateChain(actor, id, input);
    return id;
  });
  if (!result.ok) return { ok: false, error: result.error, fieldErrors: result.fieldErrors };
  if (!id) redirect("/admin/approvals/chains");
  refresh();
  return { ok: true, message: "Chain saved." };
}

export async function setChainActiveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const active = form.get("active") === "true";
  const result = await runAction(() => setChainActive(actor, text(form, "chainId"), active), { message: active ? "Chain activated." : "Chain deactivated. Open requests continue." });
  if (result.ok) refresh();
  return result;
}

export async function createRequestAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createRequest(actor, formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  redirect(`/admin/approvals/${result.data!.id}`);
}

export async function decideRequestAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => decideAndApply(actor, text(form, "requestId"), formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  refresh();
  const { status, outcome } = result.data!;
  if (outcome.kind === "failed") return { ok: true, message: `The decision is saved, but it was not carried out on the record: ${outcome.error}` };
  if (outcome.kind === "applied") return { ok: true, message: status === "REJECTED" ? "Request rejected, and so is the record." : "Request approved and carried out on the record." };
  return { ok: true, message: status === "REJECTED" ? "Request rejected." : status === "APPROVED" ? "Request approved." : "Step approved. The next approver decides now." };
}

/** From a record's own page: the title and the detail come from the record. */
export async function requestRecordApprovalAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => requestRecordApproval(actor, formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  refresh();
  return { ok: true, message: "Approval requested." };
}

/** Carries out a decision that could not be carried out when it was made. */
export async function applyRequestAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => applyRequest(actor, text(form, "requestId")), { message: "Decision carried out on the record." });
  // Also after a failure: the stored reason may have changed.
  refresh();
  return result;
}

export async function cancelRequestAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => cancelRequest(actor, text(form, "requestId")), { message: "Request cancelled." });
  if (result.ok) refresh();
  return result;
}

export async function createDelegationAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createDelegation(actor, formToObject(form)), { message: "Delegation created." });
  if (result.ok) refresh();
  return keep(result, form);
}

export async function revokeDelegationAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => revokeDelegation(actor, text(form, "delegationId")), { message: "Delegation revoked." });
  if (result.ok) refresh();
  return result;
}
