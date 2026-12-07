import { connection, type NextRequest } from "next/server";
import { DomainError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { isModuleEnabled } from "@/modules/features/flags";
import { getStaffActor } from "@/modules/identity/session";
import { exportStatementCsv, statementRange } from "@/modules/wholesale/credit.service";

/** Account statement as CSV (formula-injection safe, see src/lib/csv.ts). Limited and audited by the service. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  if (!(await isModuleEnabled(actor.businessId, "wholesale"))) return new Response("Not found", { status: 404 });
  const sp = request.nextUrl.searchParams;
  const range = statementRange(sp.get("from") ?? undefined, sp.get("to") ?? undefined);
  try {
    const { csv } = await exportStatementCsv(actor, id, range);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="statement-${range.from}-${range.to}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to see wholesale accounts.", { status: 403 });
    if (error instanceof NotFoundError) return new Response("Not found", { status: 404 });
    if (error instanceof DomainError) return new Response(error.message, { status: 400 });
    throw error;
  }
}
