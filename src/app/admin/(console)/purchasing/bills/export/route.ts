import { connection, type NextRequest } from "next/server";
import { DomainError, ForbiddenError } from "@/lib/errors";
import { isModuleEnabled } from "@/modules/features/flags";
import { getStaffActor } from "@/modules/identity/session";
import { businessDate } from "@/modules/purchasing/bill-rules";
import { exportBillsCsv } from "@/modules/purchasing/bill.service";

/** Permission-gated CSV of the bills matching the list filters (formula-injection safe, see src/lib/csv.ts). */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  if (!(await isModuleEnabled(actor.businessId, "payables"))) return new Response("Not found", { status: 404 });
  const sp = request.nextUrl.searchParams;
  const get = (key: string) => sp.get(key)?.trim() || undefined;
  try {
    const csv = await exportBillsCsv(actor, { filter: get("filter"), supplierId: get("supplier"), q: get("q") });
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="supplier-bills-${businessDate()}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export supplier bills.", { status: 403 });
    if (error instanceof DomainError && error.code === "OUT_OF_SCOPE") return new Response(error.message, { status: 403 });
    throw error;
  }
}
