"use server";

import { refresh } from "next/cache";
import { keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { addTeamMember, removeTeamMember, saveTeam } from "@/modules/identity/team.service";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

export async function saveTeamAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "teamId") || null;
  const result = await runAction(
    async () => {
      await saveTeam(actor, id, { name: text(form, "name"), isActive: id ? form.get("isActive") === "on" : true });
    },
    { message: "Team saved." },
  );
  if (result.ok) refresh();
  return keepValues(result, form, ["name", "isActive"]);
}

export async function addTeamMemberAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => addTeamMember(actor, text(form, "teamId"), text(form, "staffId")), { message: "Added to the team." });
  if (result.ok) refresh();
  return result;
}

export async function removeTeamMemberAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => removeTeamMember(actor, text(form, "teamId"), text(form, "staffId")), { message: "Removed from the team." });
  if (result.ok) refresh();
  return result;
}
