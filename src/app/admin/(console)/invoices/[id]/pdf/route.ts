import { connection, type NextRequest } from "next/server";
import { DomainError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { recordPiiAccess } from "@/modules/audit/pii";
import { getStaffActor } from "@/modules/identity/session";
import { buildInvoicePdf } from "@/modules/invoices/invoice-pdf";
import { getInvoice } from "@/modules/invoices/invoice.service";
import { invoicePdfFonts } from "@/modules/invoices/pdf-fonts";

/** The issued invoice as a PDF file (invoices.view, within the actor's record scope). */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const actor = await getStaffActor();
  if (!actor) return new Response("Sign in required", { status: 401 });
  const { id } = await params;
  try {
    const invoice = await getInvoice(actor, id);
    const pdf = buildInvoicePdf({ number: invoice.number, issuedAt: invoice.issuedAt, snapshot: invoice.snapshot, creditNotes: invoice.creditNotes }, await invoicePdfFonts());
    if (!pdf.ok) return new Response("This invoice has letters the PDF fonts cannot show (English and Bangla are supported). Open the invoice, choose Print, then save as PDF.", { status: 422, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    await recordPiiAccess(actor, "Order", invoice.order.id);
    return new Response(pdf.bytes, {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${invoice.number.replace(/[^A-Za-z0-9-]/g, "")}.pdf"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("You do not have permission to view invoices.", { status: 403 });
    if (error instanceof NotFoundError) return new Response("Invoice not found.", { status: 404 });
    if (error instanceof DomainError) return new Response(error.message, { status: 409 });
    throw error;
  }
}
