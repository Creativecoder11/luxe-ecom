-- Teams, expense branches, owner policies, purchase VAT records and leave corrections.
-- ADDITIVE: nine new tables. No existing table, column, constraint or row is changed.
-- Depends on the three Gate 7–10 migrations (expenses, retail_locations, supplier_bills, employees).
-- Same-business rules of team members and expense locations are enforced by the services (single business, D-001).
-- WRITTEN, NOT APPLIED. Apply with `prisma migrate deploy` after review.

BEGIN;

-- A. Generated from prisma/schema.prisma with `prisma migrate diff` (offline).
-- CreateTable
CREATE TABLE "staff_team_scopes" (
    "staffId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_team_scopes_pkey" PRIMARY KEY ("staffId")
);

-- CreateTable
CREATE TABLE "expense_branches" (
    "expenseId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,

    CONSTRAINT "expense_branches_pkey" PRIMARY KEY ("expenseId")
);

-- CreateTable
CREATE TABLE "staff_teams" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "staff_teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_team_members" (
    "teamId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_team_members_pkey" PRIMARY KEY ("teamId","staffId")
);

-- CreateTable
CREATE TABLE "business_policies" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "effectiveFrom" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "validatedAt" TIMESTAMP(3),
    "validatedById" TEXT,
    "activatedAt" TIMESTAMP(3),
    "activatedById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_vat" (
    "purchaseOrderId" TEXT NOT NULL,
    "treatment" TEXT NOT NULL,
    "rateBasisPoints" INTEGER NOT NULL,
    "recoveryBasisPoints" INTEGER NOT NULL,
    "rounding" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_order_vat_pkey" PRIMARY KEY ("purchaseOrderId")
);

-- CreateTable
CREATE TABLE "goods_receipt_vat" (
    "receiptId" TEXT NOT NULL,
    "netMinor" BIGINT NOT NULL,
    "vatMinor" BIGINT NOT NULL,
    "recoverableMinor" BIGINT NOT NULL,

    CONSTRAINT "goods_receipt_vat_pkey" PRIMARY KEY ("receiptId")
);

-- CreateTable
CREATE TABLE "supplier_bill_vat" (
    "billId" TEXT NOT NULL,
    "vatMinor" BIGINT NOT NULL,

    CONSTRAINT "supplier_bill_vat_pkey" PRIMARY KEY ("billId")
);

-- CreateTable
CREATE TABLE "leave_adjustments" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "leaveKind" TEXT NOT NULL,
    "daysHundredths" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expense_branches_locationId_idx" ON "expense_branches"("locationId");

-- CreateIndex
CREATE UNIQUE INDEX "staff_teams_businessId_name_key" ON "staff_teams"("businessId", "name");

-- CreateIndex
CREATE INDEX "staff_team_members_staffId_idx" ON "staff_team_members"("staffId");

-- CreateIndex
CREATE UNIQUE INDEX "business_policies_businessId_key_key" ON "business_policies"("businessId", "key");

-- CreateIndex
CREATE INDEX "leave_adjustments_employeeId_effectiveOn_idx" ON "leave_adjustments"("employeeId", "effectiveOn");

-- AddForeignKey
ALTER TABLE "staff_team_scopes" ADD CONSTRAINT "staff_team_scopes_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_branches" ADD CONSTRAINT "expense_branches_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_branches" ADD CONSTRAINT "expense_branches_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "retail_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_teams" ADD CONSTRAINT "staff_teams_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_team_members" ADD CONSTRAINT "staff_team_members_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "staff_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_team_members" ADD CONSTRAINT "staff_team_members_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_policies" ADD CONSTRAINT "business_policies_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_vat" ADD CONSTRAINT "purchase_order_vat_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_vat" ADD CONSTRAINT "goods_receipt_vat_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "goods_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_bill_vat" ADD CONSTRAINT "supplier_bill_vat_billId_fkey" FOREIGN KEY ("billId") REFERENCES "supplier_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- B. Checks (written by hand)
-- A policy runs only after a person validated it and a person activated it; both are recorded by name and time.
ALTER TABLE "business_policies" ADD CONSTRAINT "business_policies_enabled_check" CHECK (NOT "enabled" OR ("validatedAt" IS NOT NULL AND "validatedById" IS NOT NULL AND "activatedAt" IS NOT NULL AND "activatedById" IS NOT NULL));
ALTER TABLE "purchase_order_vat" ADD CONSTRAINT "purchase_order_vat_treatment_check" CHECK ("treatment" IN ('EXCLUSIVE', 'INCLUSIVE'));
ALTER TABLE "purchase_order_vat" ADD CONSTRAINT "purchase_order_vat_rounding_check" CHECK ("rounding" IN ('HALF_UP', 'FLOOR', 'CEILING'));
ALTER TABLE "purchase_order_vat" ADD CONSTRAINT "purchase_order_vat_rate_check" CHECK ("rateBasisPoints" BETWEEN 0 AND 10000);
ALTER TABLE "purchase_order_vat" ADD CONSTRAINT "purchase_order_vat_recovery_check" CHECK ("recoveryBasisPoints" BETWEEN 0 AND 10000);
ALTER TABLE "goods_receipt_vat" ADD CONSTRAINT "goods_receipt_vat_amounts_check" CHECK ("netMinor" >= 0 AND "vatMinor" >= 0 AND "recoverableMinor" >= 0 AND "recoverableMinor" <= "vatMinor");
ALTER TABLE "supplier_bill_vat" ADD CONSTRAINT "supplier_bill_vat_amount_check" CHECK ("vatMinor" >= 0);
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_days_check" CHECK ("daysHundredths" <> 0);

-- C. Immutability. reject_append_only_mutation() exists since the Gate 6 migration.
CREATE TRIGGER leave_adjustments_append_only BEFORE UPDATE OR DELETE ON "leave_adjustments" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();

COMMIT;
