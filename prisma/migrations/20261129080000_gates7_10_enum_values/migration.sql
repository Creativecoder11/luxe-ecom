-- Gates 7–10, part 1 of 2: new values on four existing enums. Additive only.
-- A separate migration, so the values are committed before part 2 uses them in CHECK constraints
-- (PostgreSQL refuses to use an enum value in the transaction that added it).
-- WRITTEN, NOT APPLIED. Apply with `prisma migrate deploy` after review.

ALTER TYPE "ProductType" ADD VALUE IF NOT EXISTS 'BUNDLE';
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'TRANSFER_OUT';
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'TRANSFER_IN';
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'PRODUCTION_CONSUME';
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'PRODUCTION_OUTPUT';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'CASH';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'BANK';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'GATEWAY';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'CREDIT';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'INITIATED';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'PENDING';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'PAID';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'FAILED';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'REFUNDED';
