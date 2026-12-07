"use server";

import { refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { createCollection, deleteDraftCollection, setCollectionPublished, updateCollection } from "@/modules/catalog/collection.service";
import { CATALOG_TAG } from "@/modules/catalog/storefront";
import { requireStaff } from "@/modules/identity/session";

function readPayload(form: FormData): unknown {
  const raw = form.get("payload");
  if (typeof raw !== "string" || raw.length > 100_000) throw new ValidationError("The form data was incomplete. Please try again.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError("The form data was incomplete. Please try again.");
  }
}

export async function saveCollectionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("collectionId") ?? "");
  if (!id) {
    const result = await runAction(async () => (await createCollection(actor, readPayload(form))).id);
    if (!result.ok) return result;
    redirect(`/admin/catalog/collections/${result.data}?created=1`);
  }
  const result = await runAction(() => updateCollection(actor, id, readPayload(form)), { message: "Collection saved." });
  if (result.ok) {
    updateTag(CATALOG_TAG);
    refresh();
  }
  return result;
}

export async function collectionLifecycleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("collectionId") ?? "");
  const op = String(form.get("op") ?? "");
  if (op === "delete") {
    const result = await runAction(() => deleteDraftCollection(actor, id));
    if (!result.ok) return result;
    updateTag(CATALOG_TAG);
    redirect("/admin/catalog/collections?deleted=1");
  }
  if (op !== "publish" && op !== "unpublish") return { ok: false, error: "Unknown action." };
  const result = await runAction(() => setCollectionPublished(actor, id, op === "publish"), {
    message: op === "publish" ? "Published: the collection is now on the store." : "Unpublished: now hidden from the store.",
  });
  if (result.ok) {
    updateTag(CATALOG_TAG);
    refresh();
  }
  return result;
}
