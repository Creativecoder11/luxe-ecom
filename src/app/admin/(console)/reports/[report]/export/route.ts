import { connection, type NextRequest } from "next/server";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { ModuleDisabledError } from "@/modules/features/flags";
import { getStaffActor } from "@/modules/identity/session";
import { isReportKey } from "@/modules/reports/report-definitions";
import { businessDay, parseReportFilters } from "@/modules/reports/report-filters";
import { exportReportCsv } from "@/modules/reports/report.service";

/** Permission-gated CSV of one report table with the page's filters (formula-injection safe, see src/lib/csv.ts). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ report: string }> }) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  const { report } = await params;
  if (!isReportKey(report)) return new Response("Report not found.", { status: 404 });
  const sp = request.nextUrl.searchParams;
  const table = sp.get("table")?.trim() || "summary";
  try {
    const { csv } = await exportReportCsv(actor, report, parseReportFilters(Object.fromEntries(sp)), table);
    const name = `${report}-${table.replace(/[^a-z-]/g, "")}-${businessDay(new Date())}.csv`;
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export this report.", { status: 403 });
    if (error instanceof ModuleDisabledError) return new Response("Report not found.", { status: 404 });
    if (error instanceof NotFoundError) return new Response("Report table not found.", { status: 404 });
    throw error;
  }
}
