import { connection, type NextRequest } from "next/server";
import { ForbiddenError } from "@/lib/errors";
import { exportCommissionsCsv } from "@/modules/distribution/commission.service";
import { isModuleEnabled } from "@/modules/features/flags";
import { getStaffActor } from "@/modules/identity/session";
import { businessDateKey } from "@/modules/wholesale/rules";

/** CSV of the commissions matching the list filters. Reps get their own only; audited by the service. */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  if (!(await isModuleEnabled(actor.businessId, "sales-reps"))) return new Response("Not found", { status: 404 });
  const get = (key: string) => request.nextUrl.searchParams.get(key)?.trim() || undefined;
  try {
    const { csv } = await exportCommissionsCsv(actor, { status: get("status"), repId: get("rep") });
    return new Response(csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="commissions-${businessDateKey()}.csv"`, "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export commissions.", { status: 403 });
    throw error;
  }
}
