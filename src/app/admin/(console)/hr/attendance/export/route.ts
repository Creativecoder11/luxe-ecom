import { connection, type NextRequest } from "next/server";
import { z } from "zod";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { isModuleEnabled } from "@/modules/features/flags";
import { exportAttendanceCsv } from "@/modules/hr/hr.service";
import { getStaffActor } from "@/modules/identity/session";

/** Permission-gated attendance CSV (formula-injection safe, see src/lib/csv.ts). */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  if (!(await isModuleEnabled(actor.businessId, "hr"))) return new Response("Not found", { status: 404 });
  const sp = request.nextUrl.searchParams;
  try {
    const { csv } = await exportAttendanceCsv(actor, { from: sp.get("from") ?? "", to: sp.get("to") ?? "", departmentId: sp.get("department")?.trim() || undefined });
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="attendance.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export attendance.", { status: 403 });
    if (error instanceof ValidationError) return new Response(error.message, { status: 400 });
    if (error instanceof z.ZodError) return new Response("Choose valid dates.", { status: 400 });
    throw error;
  }
}
