"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { cancelMyLeave, createLeaveForEmployee, decideLeave, requestMyLeave, saveAttendanceSheet, saveDepartment, saveEmployee } from "@/modules/hr/hr.service";
import { requireStaff } from "@/modules/identity/session";

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const keep = (result: ActionResult, form: FormData): ActionResult => keepValues(result, form, [...form.keys()].filter((k) => !k.startsWith("$")));

export async function saveDepartmentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => saveDepartment(actor, text(form, "departmentId") || null, { name: text(form, "name"), isActive: form.get("isActive") === "on" }), { message: "Department saved." });
  if (result.ok) refresh();
  return keep(result, form);
}

export async function saveEmployeeAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "employeeId") || null;
  const result = await runAction(() => saveEmployee(actor, id, formToObject(form)), { message: "Employee saved." });
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  if (!id) redirect(`/admin/hr/${result.data!.id}`);
  refresh();
  return { ok: true, message: result.message };
}

export async function saveAttendanceAction(_prev: ActionResult<{ saved: number }> | null, form: FormData): Promise<ActionResult<{ saved: number }>> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const payload = form.get("payload");
    if (typeof payload !== "string") throw new ValidationError("The form data was incomplete.");
    const { created, corrected } = await saveAttendanceSheet(actor, JSON.parse(payload));
    return { saved: created + corrected };
  });
  if (!result.ok) return result;
  refresh();
  return { ok: true, data: result.data, message: `${result.data!.saved} row(s) saved.` };
}

export async function createLeaveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createLeaveForEmployee(actor, text(form, "employeeId"), formToObject(form)), { message: "Leave request entered. It still needs a decision." });
  if (result.ok) refresh();
  return keep(result, form);
}

export async function decideLeaveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const approve = form.get("decision") === "APPROVED";
  const result = await runAction(() => decideLeave(actor, text(form, "leaveId"), formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  refresh();
  return { ok: true, message: approve ? `Leave approved: ${result.data!.marked} day(s) marked as leave in attendance.` : "Leave rejected." };
}

export async function requestMyLeaveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => requestMyLeave(actor, formToObject(form)), { message: "Leave requested." });
  if (result.ok) refresh();
  return keep(result, form);
}

export async function cancelMyLeaveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => cancelMyLeave(actor, text(form, "leaveId")), { message: "Request cancelled." });
  if (result.ok) refresh();
  return result;
}
