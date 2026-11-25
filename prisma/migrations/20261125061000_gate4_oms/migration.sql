-- Gate 4: order management, returns, payments, invoices and credit notes.
-- Additive only: no table, column or row is dropped. Existing returns are backfilled.

BEGIN;

-- CreateEnum
CREATE TYPE "ReturnResolution" AS ENUM ('REFUND', 'STORE_CREDIT', 'EXCHANGE', 'NO_REFUND');

-- AlterTable
ALTER TABLE "business_settings" ADD COLUMN     "returnWindowDays" INTEGER NOT NULL DEFAULT 7;

-- AlterTable
ALTER TABLE "order_notes" ADD COLUMN     "authorName" TEXT;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "reference" TEXT,
ADD COLUMN     "remittedAt" TIMESTAMP(3);

-- AlterTable: added nullable, backfilled for returns created before Gate 4, then made NOT NULL.
ALTER TABLE "return_requests" ADD COLUMN     "businessId" TEXT,
ADD COLUMN     "decidedAt" TIMESTAMP(3),
ADD COLUMN     "decidedById" TEXT,
ADD COLUMN     "number" TEXT,
ADD COLUMN     "receivedAt" TIMESTAMP(3),
ADD COLUMN     "resolution" "ReturnResolution";

UPDATE "return_requests" r SET "businessId" = o."businessId" FROM "orders" o WHERE o."id" = r."orderId";

-- RMA-000001… in creation order per business; the document sequence continues after them.
WITH numbered AS (
  SELECT "id", row_number() OVER (PARTITION BY "businessId" ORDER BY "createdAt", "id") AS n
  FROM "return_requests"
)
UPDATE "return_requests" r SET "number" = 'RMA-' || lpad(numbered.n::text, 6, '0')
FROM numbered WHERE numbered."id" = r."id";

INSERT INTO "document_sequences" ("businessId", "key", "nextValue")
SELECT "businessId", 'RETURN', count(*) + 1 FROM "return_requests" GROUP BY "businessId"
ON CONFLICT ("businessId", "key") DO UPDATE SET "nextValue" = GREATEST("document_sequences"."nextValue", EXCLUDED."nextValue");

-- Returns already decided before Gate 4: best available decision time.
UPDATE "return_requests" SET "decidedAt" = "updatedAt" WHERE "status" <> 'REQUESTED' AND "decidedAt" IS NULL;

ALTER TABLE "return_requests" ALTER COLUMN "businessId" SET NOT NULL,
ALTER COLUMN "number" SET NOT NULL;

-- CreateTable
CREATE TABLE "credit_notes" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "returnId" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "issuedById" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_returnId_key" ON "credit_notes"("returnId");

-- CreateIndex
CREATE INDEX "credit_notes_invoiceId_idx" ON "credit_notes"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_businessId_number_key" ON "credit_notes"("businessId", "number");

-- CreateIndex
CREATE INDEX "invoices_businessId_issuedAt_idx" ON "invoices"("businessId", "issuedAt");

-- CreateIndex
CREATE INDEX "payments_status_idx" ON "payments"("status");

-- CreateIndex
CREATE INDEX "return_items_orderItemId_idx" ON "return_items"("orderItemId");

-- CreateIndex
CREATE INDEX "return_requests_businessId_status_createdAt_idx" ON "return_requests"("businessId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "return_requests_businessId_number_key" ON "return_requests"("businessId", "number");

-- AddForeignKey
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "return_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Invoices and credit notes are financial documents: append-only (FR-INVOC-01).
CREATE OR REPLACE FUNCTION reject_financial_document_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER invoices_append_only
  BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION reject_financial_document_mutation();

CREATE TRIGGER credit_notes_append_only
  BEFORE UPDATE OR DELETE ON "credit_notes"
  FOR EACH ROW EXECUTE FUNCTION reject_financial_document_mutation();

-- Amounts can never be negative, quantities never zero.
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_amount_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_refund_non_negative" CHECK ("refundMinor" IS NULL OR "refundMinor" >= 0);
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_quantity_positive" CHECK ("quantity" > 0);

COMMIT;
