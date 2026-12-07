import { connection, type NextRequest } from "next/server";
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { exportReportCsv, isReportKey } from "@/modules/accounting/report.service";
import { isModuleEnabled } from "@/modules/features/flags";
import { getStaffActor } from "@/modules/identity/session";

/** CSV download of an accounting report (reports.export and accounting.view; formula-injection safe, see src/lib/csv.ts). */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  if (!(await isModuleEnabled(actor.businessId, "accounts"))) return new Response("Not found", { status: 404 });
  const sp = request.nextUrl.searchParams;
  const key = sp.get("report") ?? "";
  if (!isReportKey(key)) return new Response("Not found", { status: 404 });
  const to = sp.get("to") ?? "";
  const from = sp.get("from") ?? to;
  try {
    const csv = await exportReportCsv(actor, key, { from, to, accountId: sp.get("account") ?? undefined });
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${key}-${to}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export accounting reports.", { status: 403 });
    if (error instanceof DomainError && error.code === "OUT_OF_SCOPE") return new Response(error.message, { status: 403 });
    if (error instanceof ValidationError) return new Response(error.message, { status: 400 });
    if (error instanceof NotFoundError) return new Response(error.message, { status: 404 });
    throw error;
  }
}
