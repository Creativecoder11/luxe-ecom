import { connection, type NextRequest } from "next/server";
import { DomainError, ForbiddenError } from "@/lib/errors";
import { exportFinanceCsv, isFinanceExport } from "@/modules/finance/register.service";
import { getStaffActor } from "@/modules/identity/session";
import { businessDay, filterParams, parsePeriod } from "@/modules/reports/report-filters";

/** Permission-gated CSV of one finance register (finance.view + reports.export; formula-injection safe). */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  const sp = request.nextUrl.searchParams;
  const register = sp.get("register") ?? undefined;
  if (!isFinanceExport(register)) return new Response("Register not found.", { status: 404 });
  const dates = filterParams(Object.fromEntries(sp));
  const state = sp.get("state");
  try {
    const result = await exportFinanceCsv(actor, register, { period: parsePeriod(dates), categoryId: dates.category, state: state === "active" || state === "voided" ? state : undefined, locationId: sp.get("location")?.trim() || undefined });
    if (!result) return new Response("This register is not available until the database migration is applied.", { status: 503 });
    return new Response(result.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="finance-${register}-${businessDay(new Date())}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export finance records.", { status: 403 });
    if (error instanceof DomainError && error.code === "OUT_OF_SCOPE") return new Response(error.message, { status: 403 });
    throw error;
  }
}
