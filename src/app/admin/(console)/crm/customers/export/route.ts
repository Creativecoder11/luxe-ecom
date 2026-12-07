import { connection, type NextRequest } from "next/server";
import { ForbiddenError } from "@/lib/errors";
import { exportCustomersCsv } from "@/modules/crm/customer-export";
import { getStaffActor } from "@/modules/identity/session";

/** Permission-gated CSV download of the customers matching the list filters (formula-injection safe, see src/lib/csv.ts). */
export async function GET(request: NextRequest) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  const get = (key: string) => request.nextUrl.searchParams.get(key)?.trim() || undefined;
  try {
    const { csv } = await exportCustomersCsv(actor, { q: get("q"), tag: get("tag") });
    const date = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="customers-${date}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to export customers.", { status: 403 });
    throw error;
  }
}
