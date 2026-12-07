import { connection, type NextRequest } from "next/server";
import { ForbiddenError } from "@/lib/errors";
import { exportAuditLogsCsv } from "@/modules/audit/queries";
import { getStaffActor } from "@/modules/identity/session";

/** Permission-gated CSV download of the audit entries matching the list filters (formula-injection safe, see src/lib/csv.ts). */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  const get = (key: string) => request.nextUrl.searchParams.get(key)?.trim() || undefined;
  try {
    const csv = await exportAuditLogsCsv(actor, { entityType: get("entityType"), action: get("action"), entityId: get("entityId"), actorId: get("actor"), correlationId: get("request"), from: get("from"), to: get("to") });
    const date = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="audit-log-${date}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export the audit log.", { status: 403 });
    throw error;
  }
}
