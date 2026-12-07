"use server";

import { refresh } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { saveStaffScope } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";

export async function saveStaffScopeAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(
    async () => {
      // Always an explicit choice: a form without it (an old tab) must not change whose records are seen.
      const records = form.get("records");
      if (records !== "ALL" && records !== "TEAM" && records !== "ASSIGNED") throw new ValidationError("Choose whose records this person sees. Reload the page if the choice is missing.", { records: "Choose one" });
      return saveStaffScope(actor, String(form.get("staffId") ?? ""), {
        assignedOnly: records === "ASSIGNED",
        teamOnly: records === "TEAM",
        warehouseIds: form.getAll("warehouseIds").map(String),
        locationIds: form.getAll("locationIds").map(String),
      });
    },
    { message: "Limits saved. They apply immediately." },
  );
  if (result.ok) refresh();
  return result;
}
