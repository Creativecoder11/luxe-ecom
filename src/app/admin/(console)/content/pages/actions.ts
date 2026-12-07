"use server";

import { refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { CONTENT_TAG } from "@/modules/content/content.service";
import { createContentPage, setContentPagePublished, updateContentPage } from "@/modules/content/page.service";
import { requireStaff } from "@/modules/identity/session";

const FIELDS = ["title", "slug", "body", "showInFooter", "sortOrder", "seoTitle", "seoDescription"] as const;

export async function savePageAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("pageId") ?? "");
  const input = { ...formToObject(form), showInFooter: form.get("showInFooter") === "on" };
  if (!id) {
    const result = await runAction(async () => (await createContentPage(actor, input)).id);
    if (!result.ok) return keepValues<void>(result, form, FIELDS);
    redirect(`/admin/content/pages/${result.data}?created=1`);
  }
  const result = await runAction(() => updateContentPage(actor, id, input), { message: "Page saved." });
  if (result.ok) {
    updateTag(CONTENT_TAG);
    refresh();
  }
  return keepValues(result, form, FIELDS);
}

export async function publishPageAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("pageId") ?? "");
  const op = String(form.get("op") ?? "");
  if (op !== "publish" && op !== "unpublish") return { ok: false, error: "Unknown action." };
  const result = await runAction(() => setContentPagePublished(actor, id, op === "publish"), {
    message: op === "publish" ? "Published: the page is now on the store." : "Unpublished: now hidden from the store.",
  });
  if (result.ok) {
    updateTag(CONTENT_TAG);
    refresh();
  }
  return result;
}
