"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { createStandardAccounts, saveAccount, saveMappings } from "@/modules/accounting/account.service";
import { deleteStatementLine, importStatement, matchStatementLine, unmatchStatementLine, type StatementImportReport } from "@/modules/accounting/bank.service";
import { createDraft, deleteDraft, postEntry, reverseEntry, updateDraft } from "@/modules/accounting/journal.service";
import { postOpening } from "@/modules/accounting/opening.service";
import { closePeriod, createPeriod, reopenPeriod } from "@/modules/accounting/period.service";
import { postDocuments } from "@/modules/accounting/posting.service";
import { closeYear } from "@/modules/accounting/year-end.service";
import { requireStaff } from "@/modules/identity/session";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const CSV_MAX_BYTES = 900_000;

// ---------- Chart of accounts ----------

export async function saveAccountAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "accountId") || null;
  const result = await runAction(async () => void (await saveAccount(actor, id, { ...formToObject(form), isActive: id ? form.get("isActive") === "on" : true })), { message: "Account saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["code", "name"]);
}

export async function createStandardAccountsAction(): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await createStandardAccounts(actor)), { message: "Standard accounts and posting rules created." });
  if (result.ok) refresh();
  return result;
}

export async function saveMappingsAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const values = Object.fromEntries([...form.entries()].flatMap(([key, value]) => (key.startsWith("map:") && typeof value === "string" ? [[key.slice(4), value]] : [])));
  const result = await runAction(async () => void (await saveMappings(actor, values)), { message: "Posting rules saved." });
  if (result.ok) refresh();
  return result;
}

// ---------- Journal ----------

export async function saveDraftAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "entryId");
  const result = await runAction(async () => {
    let payload: unknown;
    try {
      payload = JSON.parse(text(form, "payload"));
    } catch {
      throw new ValidationError("The form data was incomplete. Reload the page and try again.");
    }
    if (!id) return (await createDraft(actor, payload)).id;
    await updateDraft(actor, id, payload);
    return id;
  });
  if (!result.ok) return result;
  redirect(`/admin/accounts/journal/${result.data!}?saved=1`);
}

export async function entryAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "entryId");
  const op = text(form, "op");
  const result = await runAction(
    async () => {
      if (op === "post") return void (await postEntry(actor, id));
      if (op === "reverse") return void (await reverseEntry(actor, id, formToObject(form)));
      if (op === "delete") return deleteDraft(actor, id);
      throw new ValidationError("Choose an action.");
    },
    { message: op === "post" ? "Entry posted." : "Reversal created and posted." },
  );
  if (result.ok && op === "delete") redirect("/admin/accounts/journal?deleted=1");
  if (result.ok) refresh();
  return keepValues(result, form, ["entryDate", "reason"]);
}

// ---------- Automatic posting ----------

export interface PostingOutcome {
  posted: { label: string; number: string }[];
  skipped: { label: string; reason: string }[];
}

export async function postDocumentsAction(_prev: ActionResult<PostingOutcome> | null, form: FormData): Promise<ActionResult<PostingOutcome>> {
  const actor = await requireStaff();
  const result = await runAction(() => postDocuments(actor, { keys: form.getAll("key").map(String) }));
  if (result.ok) refresh();
  return result;
}

// ---------- Periods ----------

export async function createPeriodAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await createPeriod(actor, formToObject(form))), { message: "Period created." });
  if (result.ok) refresh();
  return keepValues(result, form, ["name", "startsOn", "endsOn"]);
}

export async function periodAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "periodId");
  const op = text(form, "op");
  const result = await runAction(
    async () => {
      if (op === "close") return closePeriod(actor, id);
      if (op === "reopen") return reopenPeriod(actor, id, formToObject(form));
      throw new ValidationError("Choose an action.");
    },
    { message: op === "close" ? "Period closed." : "Period reopened." },
  );
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

// ---------- Year end and opening balances ----------

export async function closeYearAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => closeYear(actor, formToObject(form)));
  if (!result.ok) return keepValues({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form, ["acknowledge"]);
  redirect(`/admin/accounts/year-end?closed=${result.data!.number}`);
}

export async function postOpeningAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    let payload: unknown;
    try {
      payload = JSON.parse(text(form, "payload"));
    } catch {
      throw new ValidationError("The form data was incomplete. Reload the page and try again.");
    }
    return postOpening(actor, payload);
  });
  if (!result.ok) return { ok: false, error: result.error, fieldErrors: result.fieldErrors };
  redirect(`/admin/accounts/journal/${result.data!.id}`);
}

// ---------- Bank ----------

export async function importStatementAction(_prev: ActionResult<StatementImportReport> | null, form: FormData): Promise<ActionResult<StatementImportReport>> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Choose a CSV file.", { file: "Choose a CSV file" });
    if (file.size > CSV_MAX_BYTES) throw new ValidationError("The file is too large (900 KB at most).", { file: "File too large" });
    if (!/\.csv$/i.test(file.name)) throw new ValidationError("Upload a .csv file.", { file: "Upload a .csv file" });
    return importStatement(actor, text(form, "accountId"), await file.text(), { apply: form.get("mode") === "apply" });
  });
  if (result.ok && result.data?.applied) refresh();
  return result;
}

export async function statementLineAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "statementLineId");
  const op = text(form, "op");
  const result = await runAction(async () => {
    if (op === "match") return matchStatementLine(actor, { statementLineId: id, journalLineId: text(form, "journalLineId") });
    if (op === "unmatch") return unmatchStatementLine(actor, id);
    if (op === "delete") return deleteStatementLine(actor, id);
    throw new ValidationError("Choose an action.");
  });
  if (result.ok) refresh();
  return result;
}
