-- Owner decisions of 2026-12-02: (D-071) every CSV export needs reports.export, so the HR manager system role
-- gains it to keep its attendance export; (D-074) the new key payments.advance goes to owner, store admin and
-- order agent. Appended only if missing; any other edits the owner made to the role
-- are kept. Also tightens the refunds guard trigger (end of file). No table, column or constraint is changed and
-- nothing is deleted.
-- Depends on 20261129090000_gates7_10 (which creates the hr_manager role).
-- WRITTEN, NOT APPLIED. Apply with `prisma migrate deploy` after review.

BEGIN;

UPDATE "roles"
SET "permissions" = array_append("permissions", 'reports.export'), "updatedAt" = now()
WHERE "key" = 'hr_manager' AND "isSystem" AND NOT ('reports.export' = ANY ("permissions"));

-- D-074: advances on COD orders are taken by Store admins and Order agents (new key payments.advance).
-- The owner holds every permission.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'payments.advance'), "updatedAt" = now()
WHERE "key" IN ('owner', 'store_admin', 'order_agent') AND "isSystem" AND NOT ('payments.advance' = ANY ("permissions"));

-- Hardening found while writing the 2026-12-02 integration tests (not yet run): every closed refund is final, not only SUCCEEDED, so a
-- FAILED or CANCELLED refund cannot be set back to PENDING and hold refundable money again. The service already
-- changes PENDING rows only (refund.service.ts guardedUpdate). Same function name, same trigger.
CREATE OR REPLACE FUNCTION guard_refund() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'refunds rows are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" <> 'PENDING' OR NEW."amountMinor" <> OLD."amountMinor" OR NEW."orderId" <> OLD."orderId" OR NEW."method" <> OLD."method" OR NEW."currency" <> OLD."currency" THEN
    RAISE EXCEPTION 'refund % can no longer change that way', OLD."number" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMIT;
