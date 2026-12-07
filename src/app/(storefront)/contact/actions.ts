"use server";

import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { getRequestMeta } from "@/lib/request";
import { getBusinessId } from "@/modules/business/context";
import { getCustomerUser } from "@/modules/identity/session";
import { createTicketFromContactForm } from "@/modules/support/ticket.service";

export interface ContactResult {
  number: string;
  signedIn: boolean;
}

export async function contactAction(_prev: ActionResult<ContactResult> | null, form: FormData): Promise<ActionResult<ContactResult>> {
  const result = await runAction(async (): Promise<ContactResult> => {
    // Honeypot: people never see this field. Refused openly, so a browser that filled it in loses nothing.
    if (String(form.get("website") ?? "").trim() !== "") throw new ValidationError("Your message was not sent. Clear any automatically filled fields and try again.");
    const [{ ip }, user, businessId] = await Promise.all([getRequestMeta(), getCustomerUser(), getBusinessId()]);
    const ticket = await createTicketFromContactForm(businessId, user, { ...formToObject(form), email: String(form.get("email") ?? "").trim() }, ip);
    return { number: ticket.number, signedIn: user !== null };
  });
  return keepValues(result, form, ["name", "phone", "email", "subject", "category", "orderNumber", "body"]);
}
