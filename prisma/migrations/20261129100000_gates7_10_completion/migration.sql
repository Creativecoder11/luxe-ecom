-- Gates 7–10, part 3 of 3: category restrictions, courier SLA targets, approval application state and the
-- own-account quote permission for sales representatives.
-- ADDITIVE: two new tables, two nullable columns on approval_requests (created by part 2, equally unapplied).
-- Existing rows change only in section C, and only if the permission is missing.
-- WRITTEN, NOT APPLIED. Apply with `prisma migrate deploy` after review.

BEGIN;

-- A. Generated from prisma/schema.prisma with `prisma migrate diff` (offline).
-- AlterTable
ALTER TABLE "approval_requests" ADD COLUMN     "appliedAt" TIMESTAMP(3),
ADD COLUMN     "applyError" TEXT;

-- CreateTable
CREATE TABLE "category_restrictions" (
    "categoryId" TEXT NOT NULL,
    "blockedDistricts" TEXT[],
    "nonReturnable" BOOLEAN NOT NULL DEFAULT false,
    "complianceTags" TEXT[],
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "category_restrictions_pkey" PRIMARY KEY ("categoryId")
);

-- CreateTable
CREATE TABLE "courier_sla_targets" (
    "providerId" TEXT NOT NULL,
    "targetDays" INTEGER NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_sla_targets_pkey" PRIMARY KEY ("providerId")
);

-- AddForeignKey
ALTER TABLE "category_restrictions" ADD CONSTRAINT "category_restrictions_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_sla_targets" ADD CONSTRAINT "courier_sla_targets_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "courier_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- B. Checks
ALTER TABLE "courier_sla_targets" ADD CONSTRAINT "courier_sla_targets_days_check" CHECK ("targetDays" BETWEEN 1 AND 60);

-- C. Built-in roles only; appended only if missing, so running it twice changes nothing.
UPDATE "roles" SET "permissions" = array_append("permissions", 'wholesale.create'), "updatedAt" = now()
WHERE "key" IN ('sales_representative', 'store_admin') AND "isSystem" AND NOT ('wholesale.create' = ANY ("permissions"));

COMMIT;
