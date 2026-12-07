-- Till returns with nothing to refund left no record of their request key (the key lived only on the refund),
-- so a repeat of the same form recorded the return, and restocked, a second time. The key now also lives on
-- the return itself.
-- Additive only: one nullable column and its unique index. Existing rows get NULL (PostgreSQL allows any number
-- of NULLs under a unique index), nothing is backfilled, changed or deleted. Older till returns with a refund are
-- still recognised through "refunds"."idempotencyKey".
-- Matches `prisma migrate diff` from the schema without the field to the schema with it (run offline, schema to schema).
-- Depends on nothing newer than 20261019074736_order_management (which creates return_requests); it sorts after
-- the five unapplied migrations, so `prisma migrate deploy` applies those first.
-- WRITTEN, NOT APPLIED. Apply with `prisma migrate deploy` after review.

BEGIN;

ALTER TABLE "return_requests" ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "return_requests_idempotencyKey_key" ON "return_requests"("idempotencyKey");

COMMIT;
