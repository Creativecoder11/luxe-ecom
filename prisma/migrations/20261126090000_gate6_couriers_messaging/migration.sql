-- Gate 6: couriers, shipments, COD remittance, messaging outbox worker, reservation expiry.
-- Additive: new enums/tables/columns, constraints and triggers on NEW tables only, backfill of NEW rows.
-- Existing rows changed: outbox_events backlog marked processed ('not dispatched'), order_agent role gains
-- couriers.manage. Nothing is dropped, renamed or deleted. Reviewed by hand (see docs/GATE6_PLAN.md §2).
-- ALTER TYPE ... ADD VALUE 'EXPIRED' is not used later in this transaction (PostgreSQL requirement).

BEGIN;

-- CreateEnum
CREATE TYPE "ProviderStatus" AS ENUM ('UNCONFIGURED', 'SANDBOX', 'ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('NOT_BOOKED', 'BOOKED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED', 'RTO_INITIATED', 'RETURNED_TO_ORIGIN', 'EXCEPTION');

-- CreateEnum
CREATE TYPE "ShipmentEventSource" AS ENUM ('MANUAL', 'WEBHOOK', 'POLL', 'SYSTEM', 'BACKFILL');

-- CreateEnum
CREATE TYPE "TrackingExceptionKind" AS ENUM ('STUCK', 'MISSING_UPDATE', 'DELIVERY_FAILED', 'DAMAGED', 'RETURNED_TO_ORIGIN', 'ADDRESS_ISSUE', 'CUSTOMER_UNREACHABLE', 'OTHER');

-- CreateEnum
CREATE TYPE "TrackingExceptionStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "RemittanceStatus" AS ENUM ('DRAFT', 'RECONCILED', 'DISPUTED', 'VOID');

-- CreateEnum
CREATE TYPE "RemittanceItemResult" AS ENUM ('MATCHED', 'SHORT', 'OVER', 'NOT_DELIVERED', 'UNKNOWN_PARCEL');

-- CreateEnum
CREATE TYPE "CourierChargeKind" AS ENUM ('DELIVERY', 'COD_FEE', 'RETURN', 'OTHER');

-- CreateEnum
CREATE TYPE "MessageChannel" AS ENUM ('SMS', 'EMAIL');

-- CreateEnum
CREATE TYPE "MessagePurpose" AS ENUM ('TRANSACTIONAL', 'MARKETING');

-- CreateEnum
CREATE TYPE "DispatchStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED_NO_CONSENT', 'SKIPPED_NO_RECIPIENT', 'UNCONFIGURED');

-- AlterEnum
ALTER TYPE "ReservationStatus" ADD VALUE 'EXPIRED';

-- AlterTable
ALTER TABLE "business_settings" ADD COLUMN     "reservationExpiryEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reservationExpiryHours" INTEGER NOT NULL DEFAULT 72,
ADD COLUMN     "stuckShipmentDays" INTEGER NOT NULL DEFAULT 3;

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "lockedBy" TEXT,
ADD COLUMN     "note" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "reservationExpiredAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "courier_providers" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "adapter" TEXT,
    "manualEnabled" BOOLEAN NOT NULL DEFAULT true,
    "apiStatus" "ProviderStatus" NOT NULL DEFAULT 'UNCONFIGURED',
    "credentialRef" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "lastCheckAt" TIMESTAMP(3),
    "lastCheckError" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "status" "ShipmentStatus" NOT NULL DEFAULT 'NOT_BOOKED',
    "statusBeforeException" "ShipmentStatus",
    "trackingCode" TEXT,
    "consignmentId" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "codAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "chargeMinor" INTEGER,
    "bookedAt" TIMESTAMP(3),
    "bookedById" TEXT,
    "pickedUpAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "returnedAt" TIMESTAMP(3),
    "lastEventAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "backfilled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_events" (
    "id" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "fromStatus" "ShipmentStatus",
    "status" "ShipmentStatus" NOT NULL,
    "providerStatusRaw" TEXT,
    "note" TEXT,
    "location" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" "ShipmentEventSource" NOT NULL,
    "actorId" TEXT,
    "dedupKey" TEXT NOT NULL,

    CONSTRAINT "shipment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_exceptions" (
    "id" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "kind" "TrackingExceptionKind" NOT NULL,
    "status" "TrackingExceptionStatus" NOT NULL DEFAULT 'OPEN',
    "note" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolution" TEXT,

    CONSTRAINT "tracking_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_remittances" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "statementRef" TEXT NOT NULL,
    "statementDate" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "expectedMinor" INTEGER NOT NULL DEFAULT 0,
    "receivedMinor" INTEGER NOT NULL DEFAULT 0,
    "chargesMinor" INTEGER NOT NULL DEFAULT 0,
    "differenceMinor" INTEGER NOT NULL DEFAULT 0,
    "status" "RemittanceStatus" NOT NULL DEFAULT 'DRAFT',
    "note" TEXT,
    "createdById" TEXT,
    "reconciledById" TEXT,
    "reconciledAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cod_remittances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_remittance_items" (
    "id" TEXT NOT NULL,
    "remittanceId" TEXT NOT NULL,
    "shipmentId" TEXT,
    "paymentId" TEXT,
    "trackingCode" TEXT NOT NULL,
    "expectedMinor" INTEGER NOT NULL DEFAULT 0,
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "chargeMinor" INTEGER NOT NULL DEFAULT 0,
    "result" "RemittanceItemResult" NOT NULL,
    "note" TEXT,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_remittance_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_charges" (
    "id" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "remittanceId" TEXT,
    "kind" "CourierChargeKind" NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "amountMinor" INTEGER NOT NULL,
    "note" TEXT,
    "recordedById" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messaging_providers" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "adapter" TEXT NOT NULL,
    "status" "ProviderStatus" NOT NULL DEFAULT 'UNCONFIGURED',
    "credentialRef" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "lastCheckAt" TIMESTAMP(3),
    "lastCheckError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "messaging_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "purpose" "MessagePurpose" NOT NULL DEFAULT 'TRANSACTIONAL',
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_dispatches" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "outboxEventId" TEXT,
    "templateId" TEXT,
    "templateVersion" INTEGER,
    "event" TEXT NOT NULL,
    "orderId" TEXT,
    "customerId" TEXT,
    "channel" "MessageChannel" NOT NULL,
    "purpose" "MessagePurpose" NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "recipientMasked" TEXT,
    "recipientHash" TEXT,
    "status" "DispatchStatus" NOT NULL DEFAULT 'QUEUED',
    "provider" TEXT,
    "providerMessageId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "renderedSubject" TEXT,
    "renderedBody" TEXT,
    "dedupKey" TEXT NOT NULL,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "message_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_dispatch_events" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "status" "DispatchStatus" NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_dispatch_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_heartbeats" (
    "id" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "pid" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastBeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMP(3),
    "processedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "version" TEXT,

    CONSTRAINT "worker_heartbeats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_runs" (
    "id" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "businessId" TEXT,
    "workerId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "result" JSONB,
    "error" TEXT,

    CONSTRAINT "job_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "courier_providers_businessId_code_key" ON "courier_providers"("businessId", "code");

-- CreateIndex
CREATE INDEX "shipments_orderId_idx" ON "shipments"("orderId");

-- CreateIndex
CREATE INDEX "shipments_businessId_status_lastEventAt_idx" ON "shipments"("businessId", "status", "lastEventAt");

-- CreateIndex
CREATE INDEX "shipments_providerId_trackingCode_idx" ON "shipments"("providerId", "trackingCode");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_events_dedupKey_key" ON "shipment_events"("dedupKey");

-- CreateIndex
CREATE INDEX "shipment_events_shipmentId_occurredAt_idx" ON "shipment_events"("shipmentId", "occurredAt");

-- CreateIndex
CREATE INDEX "tracking_exceptions_status_openedAt_idx" ON "tracking_exceptions"("status", "openedAt");

-- CreateIndex
CREATE INDEX "tracking_exceptions_shipmentId_idx" ON "tracking_exceptions"("shipmentId");

-- CreateIndex
CREATE INDEX "cod_remittances_providerId_statementDate_idx" ON "cod_remittances"("providerId", "statementDate");

-- CreateIndex
CREATE UNIQUE INDEX "cod_remittances_businessId_number_key" ON "cod_remittances"("businessId", "number");

-- CreateIndex
CREATE INDEX "cod_remittance_items_shipmentId_idx" ON "cod_remittance_items"("shipmentId");

-- CreateIndex
CREATE INDEX "cod_remittance_items_paymentId_idx" ON "cod_remittance_items"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "cod_remittance_items_remittanceId_trackingCode_key" ON "cod_remittance_items"("remittanceId", "trackingCode");

-- CreateIndex
CREATE UNIQUE INDEX "courier_charges_idempotencyKey_key" ON "courier_charges"("idempotencyKey");

-- CreateIndex
CREATE INDEX "courier_charges_shipmentId_idx" ON "courier_charges"("shipmentId");

-- CreateIndex
CREATE INDEX "courier_charges_remittanceId_idx" ON "courier_charges"("remittanceId");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_providers_businessId_channel_adapter_key" ON "messaging_providers"("businessId", "channel", "adapter");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_businessId_event_channel_locale_key" ON "notification_templates"("businessId", "event", "channel", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "message_dispatches_dedupKey_key" ON "message_dispatches"("dedupKey");

-- CreateIndex
CREATE INDEX "message_dispatches_businessId_status_createdAt_idx" ON "message_dispatches"("businessId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "message_dispatches_orderId_idx" ON "message_dispatches"("orderId");

-- CreateIndex
CREATE INDEX "message_dispatches_customerId_createdAt_idx" ON "message_dispatches"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "message_dispatch_events_dispatchId_createdAt_idx" ON "message_dispatch_events"("dispatchId", "createdAt");

-- CreateIndex
CREATE INDEX "worker_heartbeats_lastBeatAt_idx" ON "worker_heartbeats"("lastBeatAt");

-- CreateIndex
CREATE INDEX "job_runs_job_startedAt_idx" ON "job_runs"("job", "startedAt");

-- CreateIndex
CREATE INDEX "outbox_events_status_lockedAt_idx" ON "outbox_events"("status", "lockedAt");

-- AddForeignKey
ALTER TABLE "courier_providers" ADD CONSTRAINT "courier_providers_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "courier_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_events" ADD CONSTRAINT "shipment_events_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_exceptions" ADD CONSTRAINT "tracking_exceptions_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "courier_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittance_items" ADD CONSTRAINT "cod_remittance_items_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "cod_remittances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittance_items" ADD CONSTRAINT "cod_remittance_items_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittance_items" ADD CONSTRAINT "cod_remittance_items_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_charges" ADD CONSTRAINT "courier_charges_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_charges" ADD CONSTRAINT "courier_charges_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "cod_remittances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messaging_providers" ADD CONSTRAINT "messaging_providers_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_dispatches" ADD CONSTRAINT "message_dispatches_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_dispatches" ADD CONSTRAINT "message_dispatches_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "outbox_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_dispatches" ADD CONSTRAINT "message_dispatches_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "notification_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_dispatches" ADD CONSTRAINT "message_dispatches_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_dispatch_events" ADD CONSTRAINT "message_dispatch_events_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "message_dispatches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===========================================================================
-- Hand-written section (reviewed). Constraints Prisma cannot express, append-only and
-- immutability triggers, the shipment backfill, the outbox backlog cutoff and one role update.
-- Existing rows are never deleted; the only UPDATEs are listed in sections D, E and F.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- A. Integrity constraints
-- ---------------------------------------------------------------------------
ALTER TABLE "business_settings"
  ADD CONSTRAINT "business_settings_stuck_days_range" CHECK ("stuckShipmentDays" BETWEEN 1 AND 30),
  ADD CONSTRAINT "business_settings_reservation_hours_range" CHECK ("reservationExpiryHours" BETWEEN 1 AND 720);

-- Honest provider status (MVP 11): SANDBOX/ACTIVE only with an adapter, a credential reference
-- (an environment variable NAME, never a secret value) and a recorded successful check.
ALTER TABLE "courier_providers"
  ADD CONSTRAINT "courier_providers_status_honest" CHECK (
    "apiStatus" NOT IN ('SANDBOX', 'ACTIVE') OR ("adapter" IS NOT NULL AND "credentialRef" IS NOT NULL AND "verifiedAt" IS NOT NULL)),
  ADD CONSTRAINT "courier_providers_credential_ref_is_env_name" CHECK ("credentialRef" IS NULL OR "credentialRef" ~ '^[A-Z][A-Z0-9_]{2,63}$');

ALTER TABLE "messaging_providers"
  ADD CONSTRAINT "messaging_providers_status_honest" CHECK (
    "status" NOT IN ('SANDBOX', 'ACTIVE') OR ("credentialRef" IS NOT NULL AND "verifiedAt" IS NOT NULL AND "adapter" NOT IN ('none', 'manual'))),
  ADD CONSTRAINT "messaging_providers_credential_ref_is_env_name" CHECK ("credentialRef" IS NULL OR "credentialRef" ~ '^[A-Z][A-Z0-9_]{2,63}$');

ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_amounts_non_negative" CHECK ("codAmountMinor" >= 0 AND ("chargeMinor" IS NULL OR "chargeMinor" >= 0)),
  -- A booked parcel always has a tracking code (manual booking requires one).
  ADD CONSTRAINT "shipments_booked_has_tracking" CHECK ("status" = 'NOT_BOOKED' OR "trackingCode" IS NOT NULL),
  -- EXCEPTION always remembers where to resume; no other status carries it.
  ADD CONSTRAINT "shipments_exception_resume_status" CHECK (("status" = 'EXCEPTION') = ("statusBeforeException" IS NOT NULL));

ALTER TABLE "cod_remittances"
  ADD CONSTRAINT "cod_remittances_amounts_non_negative" CHECK ("expectedMinor" >= 0 AND "receivedMinor" >= 0 AND "chargesMinor" >= 0),
  ADD CONSTRAINT "cod_remittances_difference_consistent" CHECK ("differenceMinor" = "receivedMinor" + "chargesMinor" - "expectedMinor"),
  ADD CONSTRAINT "cod_remittances_reconciled_stamped" CHECK ("status" NOT IN ('RECONCILED', 'DISPUTED') OR ("reconciledAt" IS NOT NULL AND "reconciledById" IS NOT NULL)),
  ADD CONSTRAINT "cod_remittances_void_explained" CHECK ("status" <> 'VOID' OR ("voidedAt" IS NOT NULL AND "voidReason" IS NOT NULL));

ALTER TABLE "cod_remittance_items"
  ADD CONSTRAINT "cod_remittance_items_amounts_non_negative" CHECK ("expectedMinor" >= 0 AND "collectedMinor" >= 0 AND "chargeMinor" >= 0),
  -- Only a matched line can settle (mark a payment REMITTED); mismatches stay open for follow-up.
  ADD CONSTRAINT "cod_remittance_items_settle_only_matched" CHECK ("settledAt" IS NULL OR ("result" = 'MATCHED' AND "paymentId" IS NOT NULL AND "shipmentId" IS NOT NULL));

ALTER TABLE "courier_charges"
  ADD CONSTRAINT "courier_charges_amount_non_negative" CHECK ("amountMinor" >= 0),
  ADD CONSTRAINT "courier_charges_void_explained" CHECK ("voidedAt" IS NULL OR "voidReason" IS NOT NULL);

-- Delivery honesty (MVP 11): SENT/DELIVERED require a real provider and its message id.
ALTER TABLE "message_dispatches"
  ADD CONSTRAINT "message_dispatches_sent_requires_provider" CHECK (
    "status" NOT IN ('SENT', 'DELIVERED')
    OR ("provider" IS NOT NULL AND "provider" NOT IN ('none', 'manual', 'unconfigured') AND "providerMessageId" IS NOT NULL AND "sentAt" IS NOT NULL)),
  ADD CONSTRAINT "message_dispatches_delivered_stamped" CHECK ("status" <> 'DELIVERED' OR "deliveredAt" IS NOT NULL),
  ADD CONSTRAINT "message_dispatches_attempts_non_negative" CHECK ("attempts" >= 0);

ALTER TABLE "worker_heartbeats"
  ADD CONSTRAINT "worker_heartbeats_counts_non_negative" CHECK ("processedCount" >= 0 AND "failedCount" >= 0);

ALTER TABLE "job_runs"
  ADD CONSTRAINT "job_runs_status_valid" CHECK ("status" IN ('RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED'));

-- ---------------------------------------------------------------------------
-- B. Partial unique indexes (duplicate prevention)
-- ---------------------------------------------------------------------------
-- One live shipment per order.
CREATE UNIQUE INDEX "shipments_one_live_per_order" ON "shipments" ("orderId") WHERE "cancelledAt" IS NULL;
-- A tracking code is unique per courier for new bookings. Backfilled rows are excluded because the
-- development data already has one code (PTH-4455) on 5 orders; the application also checks them.
CREATE UNIQUE INDEX "shipments_tracking_unique_per_provider" ON "shipments" ("providerId", "trackingCode")
  WHERE "trackingCode" IS NOT NULL AND "cancelledAt" IS NULL AND NOT "backfilled";
-- One open exception of each kind per shipment (stuck detection is idempotent).
CREATE UNIQUE INDEX "tracking_exceptions_one_open_per_kind" ON "tracking_exceptions" ("shipmentId", "kind") WHERE "status" = 'OPEN';
-- A courier statement can be entered once (a voided draft frees the reference).
CREATE UNIQUE INDEX "cod_remittances_statement_once" ON "cod_remittances" ("providerId", lower(btrim("statementRef"))) WHERE "status" <> 'VOID';
-- A payment / shipment can be settled by at most one remittance line, ever (no double remittance).
CREATE UNIQUE INDEX "cod_remittance_items_payment_settled_once" ON "cod_remittance_items" ("paymentId") WHERE "settledAt" IS NOT NULL;
CREATE UNIQUE INDEX "cod_remittance_items_shipment_settled_once" ON "cod_remittance_items" ("shipmentId") WHERE "settledAt" IS NOT NULL;

-- ---------------------------------------------------------------------------
-- C. Append-only and immutability triggers (financial history is preserved)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION reject_append_only_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER shipment_events_append_only BEFORE UPDATE OR DELETE ON "shipment_events"
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
CREATE TRIGGER message_dispatch_events_append_only BEFORE UPDATE OR DELETE ON "message_dispatch_events"
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();

-- Remittances: never deleted; editable only while DRAFT (RECONCILED/DISPUTED/VOID are final).
CREATE OR REPLACE FUNCTION guard_cod_remittance() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cod_remittances rows are never deleted (void the draft instead)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'cod_remittances % is % and can no longer change', OLD."number", OLD."status" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cod_remittances_guard BEFORE UPDATE OR DELETE ON "cod_remittances"
  FOR EACH ROW EXECUTE FUNCTION guard_cod_remittance();

-- Remittance lines: added, changed or removed only while their remittance is a DRAFT.
CREATE OR REPLACE FUNCTION guard_cod_remittance_item() RETURNS trigger AS $$
DECLARE parent_status "RemittanceStatus";
BEGIN
  SELECT "status" INTO parent_status FROM "cod_remittances"
    WHERE "id" = CASE WHEN TG_OP = 'INSERT' THEN NEW."remittanceId" ELSE OLD."remittanceId" END;
  IF parent_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'cod_remittance_items of a % remittance can no longer change (% rejected)', parent_status, TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."remittanceId" <> OLD."remittanceId" THEN
    RAISE EXCEPTION 'cod_remittance_items cannot move between remittances' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cod_remittance_items_guard BEFORE INSERT OR UPDATE OR DELETE ON "cod_remittance_items"
  FOR EACH ROW EXECUTE FUNCTION guard_cod_remittance_item();

-- Courier charges: never deleted; the only allowed change is voiding once (who/when/why).
CREATE OR REPLACE FUNCTION guard_courier_charge() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'courier_charges rows are never deleted (void the charge instead)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."voidedAt" IS NOT NULL OR NEW."voidedAt" IS NULL
     OR (to_jsonb(NEW) - ARRAY['voidedAt', 'voidedById', 'voidReason']) <> (to_jsonb(OLD) - ARRAY['voidedAt', 'voidedById', 'voidReason']) THEN
    RAISE EXCEPTION 'courier_charges can only be voided once; other changes are rejected' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER courier_charges_guard BEFORE UPDATE OR DELETE ON "courier_charges"
  FOR EACH ROW EXECUTE FUNCTION guard_courier_charge();

-- ---------------------------------------------------------------------------
-- D. Backfill (new rows only; orders.courierName / trackingCode are left exactly as they are)
-- ---------------------------------------------------------------------------
-- D1. Courier providers per business: the common Bangladeshi couriers (manual mode, API
-- UNCONFIGURED) plus an "own rider / other" entry.
INSERT INTO "courier_providers" ("id", "businessId", "code", "name", "adapter", "sortOrder", "createdAt", "updatedAt")
SELECT 'cpv_' || md5(b."id" || ':' || v.code), b."id", v.code, v.name, v.adapter, v.sort, now(), now()
FROM "businesses" b
CROSS JOIN (VALUES
  ('steadfast', 'Steadfast', 'steadfast', 10),
  ('pathao', 'Pathao Courier', 'pathao', 20),
  ('redx', 'RedX', 'redx', 30),
  ('own_rider', 'Own rider / other', NULL, 90)
) AS v(code, name, adapter, sort);

-- D2. Map each tracked order to a provider. Known names map to the seeded couriers; any other
-- free-text courier name gets its own manual provider (named exactly as staff typed it).
CREATE TEMP TABLE g6_order_courier ON COMMIT DROP AS
SELECT o."id" AS order_id, o."businessId" AS business_id, btrim(o."courierName") AS raw_name,
  CASE
    WHEN lower(o."courierName") LIKE '%steadfast%' THEN 'steadfast'
    WHEN lower(o."courierName") LIKE '%pathao%' THEN 'pathao'
    WHEN lower(o."courierName") ~ 'red\s?x' THEN 'redx'
    WHEN o."courierName" IS NULL OR btrim(o."courierName") = '' THEN 'own_rider'
    ELSE 'legacy_' || left(md5(lower(btrim(o."courierName"))), 10)
  END AS code
FROM "orders" o
WHERE o."trackingCode" IS NOT NULL AND btrim(o."trackingCode") <> '';

INSERT INTO "courier_providers" ("id", "businessId", "code", "name", "adapter", "sortOrder", "createdAt", "updatedAt")
SELECT DISTINCT ON (business_id, code) 'cpv_' || md5(business_id || ':' || code), business_id, code, raw_name, NULL, 80, now(), now()
FROM g6_order_courier
WHERE code LIKE 'legacy\_%'
ORDER BY business_id, code, raw_name;

-- D3. One shipment per tracked order. Status comes only from what the order record proves:
-- SHIPPED → PICKED_UP (handed to the courier; no transit update is invented), delivered and
-- customer-return states → DELIVERED, DELIVERY_FAILED → FAILED, RETURNED after a failed delivery
-- → RETURNED_TO_ORIGIN.
INSERT INTO "shipments" ("id", "businessId", "orderId", "providerId", "status", "trackingCode", "currency",
  "codAmountMinor", "bookedAt", "pickedUpAt", "deliveredAt", "returnedAt", "lastEventAt", "backfilled", "createdAt", "updatedAt")
SELECT
  'shp_' || md5(o."id"),
  o."businessId",
  o."id",
  'cpv_' || md5(m.business_id || ':' || m.code),
  s.status::"ShipmentStatus",
  btrim(o."trackingCode"),
  o."currency",
  COALESCE((SELECT p."amountMinor" FROM "payments" p WHERE p."orderId" = o."id" ORDER BY p."createdAt" DESC LIMIT 1), o."totalMinor"),
  shipped.at,
  shipped.at,
  CASE WHEN s.status = 'DELIVERED' THEN COALESCE(o."deliveredAt", delivered.at) END,
  CASE WHEN s.status = 'RETURNED_TO_ORIGIN' THEN rto.at END,
  GREATEST(shipped.at, CASE WHEN s.status = 'DELIVERED' THEN COALESCE(o."deliveredAt", delivered.at) END, rto.at, last_courier.at),
  true,
  now(),
  now()
FROM "orders" o
JOIN g6_order_courier m ON m.order_id = o."id"
LEFT JOIN LATERAL (SELECT COALESCE(o."shippedAt", (SELECT min(h."createdAt") FROM "order_status_history" h WHERE h."orderId" = o."id" AND h."toStatus" = 'SHIPPED'), o."updatedAt") AS at) shipped ON true
LEFT JOIN LATERAL (SELECT max(h."createdAt") AS at FROM "order_status_history" h WHERE h."orderId" = o."id" AND h."toStatus" = 'DELIVERED') delivered ON true
LEFT JOIN LATERAL (SELECT max(h."createdAt") AS at FROM "order_status_history" h WHERE h."orderId" = o."id" AND h."fromStatus" = 'DELIVERY_FAILED' AND h."toStatus" = 'RETURNED') rto ON true
LEFT JOIN LATERAL (SELECT max(h."createdAt") AS at FROM "order_status_history" h WHERE h."orderId" = o."id" AND h."toStatus" IN ('SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED')) last_courier ON true
CROSS JOIN LATERAL (SELECT CASE
    WHEN o."status" = 'SHIPPED' THEN 'PICKED_UP'
    WHEN o."status" = 'OUT_FOR_DELIVERY' THEN 'OUT_FOR_DELIVERY'
    WHEN o."status" = 'DELIVERY_FAILED' THEN 'FAILED'
    WHEN o."status" = 'RETURNED' AND rto.at IS NOT NULL THEN 'RETURNED_TO_ORIGIN'
    WHEN o."status" IN ('DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURNED', 'PARTIALLY_RETURNED') THEN 'DELIVERED'
    ELSE 'BOOKED'
  END AS status) s;

-- D4. Timeline: one BACKFILL event per courier-related order history row (who and when preserved).
INSERT INTO "shipment_events" ("id", "shipmentId", "fromStatus", "status", "note", "occurredAt", "recordedAt", "source", "actorId", "dedupKey")
SELECT
  'she_' || md5(e.history_id),
  e.shipment_id,
  (lag(e.status) OVER (PARTITION BY e.shipment_id ORDER BY e.at, e.history_id))::"ShipmentStatus",
  e.status::"ShipmentStatus",
  left('Imported from order history at the Gate 6 migration' || COALESCE(' · ' || e.history_note, ''), 500),
  e.at,
  now(),
  'BACKFILL'::"ShipmentEventSource",
  e.actor_id,
  'backfill:history:' || e.history_id
FROM (
  SELECT sh."id" AS shipment_id, h."id" AS history_id, h."createdAt" AS at, h."actorId" AS actor_id, h."note" AS history_note,
    CASE
      WHEN h."toStatus" = 'SHIPPED' THEN 'PICKED_UP'
      WHEN h."toStatus" = 'OUT_FOR_DELIVERY' THEN 'OUT_FOR_DELIVERY'
      WHEN h."toStatus" = 'DELIVERED' THEN 'DELIVERED'
      WHEN h."toStatus" = 'DELIVERY_FAILED' THEN 'FAILED'
      WHEN h."toStatus" = 'RETURNED' AND h."fromStatus" = 'DELIVERY_FAILED' THEN 'RETURNED_TO_ORIGIN'
    END AS status
  FROM "shipments" sh
  JOIN "order_status_history" h ON h."orderId" = sh."orderId"
  WHERE sh."backfilled"
    AND (h."toStatus" IN ('SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED')
         OR (h."toStatus" = 'RETURNED' AND h."fromStatus" = 'DELIVERY_FAILED'))
) e;

-- Shipments whose order has no courier history rows still get one event, so every timeline starts.
INSERT INTO "shipment_events" ("id", "shipmentId", "fromStatus", "status", "note", "occurredAt", "recordedAt", "source", "actorId", "dedupKey")
SELECT 'she_' || md5('order:' || sh."orderId"), sh."id", NULL::"ShipmentStatus", sh."status",
  'Imported from the order''s courier and tracking fields at the Gate 6 migration',
  COALESCE(sh."lastEventAt", sh."bookedAt", now()), now(), 'BACKFILL'::"ShipmentEventSource", NULL, 'backfill:order:' || sh."orderId"
FROM "shipments" sh
WHERE sh."backfilled" AND NOT EXISTS (SELECT 1 FROM "shipment_events" ev WHERE ev."shipmentId" = sh."id");

-- ---------------------------------------------------------------------------
-- E. Outbox backlog cutoff (owner decision 5): events written before the Gate 6 worker existed
-- never produce customer messages. Rows are kept (history preserved), marked processed.
-- ---------------------------------------------------------------------------
UPDATE "outbox_events"
SET "status" = 'SUCCEEDED', "processedAt" = now(), "note" = 'not dispatched', "updatedAt" = now()
WHERE "status" IN ('PENDING', 'FAILED');

-- ---------------------------------------------------------------------------
-- F. Role matrix (owner decision 2): Order agents book shipments, so the system role gains
-- couriers.manage. Appended only if missing; any other edits the owner made to the role are kept.
-- ---------------------------------------------------------------------------
UPDATE "roles"
SET "permissions" = array_append("permissions", 'couriers.manage'), "updatedAt" = now()
WHERE "key" = 'order_agent' AND "isSystem" AND NOT ('couriers.manage' = ANY ("permissions"));

-- ---------------------------------------------------------------------------
-- G. One audit record per business describing what this migration changed.
-- ---------------------------------------------------------------------------
INSERT INTO "audit_logs" ("id", "businessId", "actorType", "actorId", "action", "entityType", "entityId", "reason", "after", "createdAt")
SELECT 'aud_g6_' || md5(b."id"), b."id", 'SYSTEM'::"ActorType", NULL, 'system.gate6_migration', 'Business', b."id",
  'Gate 6 migration: shipment backfill, outbox backlog cutoff, order agent couriers.manage',
  jsonb_build_object(
    'courierProviders', (SELECT count(*) FROM "courier_providers" c WHERE c."businessId" = b."id"),
    'shipmentsBackfilled', (SELECT count(*) FROM "shipments" s WHERE s."businessId" = b."id" AND s."backfilled"),
    'shipmentEventsBackfilled', (SELECT count(*) FROM "shipment_events" ev JOIN "shipments" s ON s."id" = ev."shipmentId" WHERE s."businessId" = b."id" AND ev."source" = 'BACKFILL'),
    'outboxMarkedNotDispatched', (SELECT count(*) FROM "outbox_events" ob WHERE ob."businessId" = b."id" AND ob."note" = 'not dispatched'),
    'orderAgentHasCouriersManage', (SELECT bool_or('couriers.manage' = ANY (r."permissions")) FROM "roles" r WHERE r."businessId" = b."id" AND r."key" = 'order_agent')
  ),
  now()
FROM "businesses" b;

COMMIT;
