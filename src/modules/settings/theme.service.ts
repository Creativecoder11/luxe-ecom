import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { getBusinessId } from "@/modules/business/context";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { contrastErrors, parseTheme, themeCss, themeSchema } from "./theme";

/** Storefront pages read the theme under this tag; saving it expires them. */
export const THEME_TAG = "storefront-theme";

/** CSS of the saved theme, or null for the built-in look (also while the table does not exist yet). */
export async function getStorefrontThemeCss(): Promise<string | null> {
  "use cache";
  cacheTag(THEME_TAG);
  cacheLife("hours");
  const businessId = await getBusinessId();
  const row = await orIfTableMissing((client) => client.storefrontTheme.findUnique({ where: { businessId }, select: { data: true } }), null);
  return row ? themeCss(parseTheme(row.data)) : null;
}

export async function getThemeForAdmin(actor: StaffActor) {
  assertCan(actor, "content.manage");
  const row = await db.storefrontTheme.findUnique({ where: { businessId: actor.businessId }, select: { data: true, updatedAt: true } });
  return { theme: parseTheme(row?.data), updatedAt: row?.updatedAt ?? null };
}

/** Saves the theme; unreadable colour combinations are refused (WCAG AA, 4.5:1). */
export async function saveTheme(actor: StaffActor, raw: unknown): Promise<void> {
  assertCan(actor, "content.manage");
  const theme = themeSchema.parse(raw);
  const errors = contrastErrors(theme);
  if (Object.keys(errors).length) throw new ValidationError("Some text would be hard to read with these colours. Nothing was saved.", errors);
  await db.$transaction(async (tx) => {
    const before = await tx.storefrontTheme.findUnique({ where: { businessId: actor.businessId }, select: { data: true } });
    await tx.storefrontTheme.upsert({
      where: { businessId: actor.businessId },
      create: { businessId: actor.businessId, data: theme, updatedById: actor.userId },
      update: { data: theme, updatedById: actor.userId },
    });
    await recordAudit(tx, actor, {
      action: "content.theme_updated",
      entityType: "StorefrontTheme",
      entityId: actor.businessId,
      before: before ? parseTheme(before.data) : undefined,
      after: theme,
    });
  });
}
