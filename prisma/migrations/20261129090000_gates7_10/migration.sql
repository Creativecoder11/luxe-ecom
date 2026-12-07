-- Gates 7–10 and Release 1 gaps, part 2 of 2: 66 new tables and 31 new enum types.
-- ADDITIVE: no DROP/TRUNCATE/DELETE/RENAME and no change to existing tables' columns. Existing rows change
-- only in section D (store_admin gains new permissions). One transaction: all of it or none of it.
-- WRITTEN, NOT APPLIED. Apply with `prisma migrate deploy` after review.

BEGIN;

-- A. Generated from prisma/schema.prisma with `prisma migrate diff` (offline).
-- CreateEnum
CREATE TYPE "IntegrationKind" AS ENUM ('PAYMENT', 'META', 'VOICE', 'ACCOUNTING');

-- CreateEnum
CREATE TYPE "WebhookStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED');

-- CreateEnum
CREATE TYPE "PublishStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "RiskFlagStatus" AS ENUM ('OPEN', 'CLEARED', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "PaymentTransactionKind" AS ENUM ('INITIATE', 'CALLBACK', 'VERIFY', 'REFUND', 'RECONCILE');

-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'RUNNING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ChannelMessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BillStatus" AS ENUM ('UNPAID', 'PARTIAL', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "ShiftStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "CreditEntryKind" AS ENUM ('CHARGE', 'PAYMENT', 'ADJUSTMENT', 'RETURN');

-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('REQUESTED', 'DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED');

-- CreateEnum
CREATE TYPE "CommissionStatus" AS ENUM ('ACCRUED', 'APPROVED', 'PAID', 'REVERSED');

-- CreateEnum
CREATE TYPE "LedgerAccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "PeriodStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('DRAFT', 'POSTED');

-- CreateEnum
CREATE TYPE "EmployeeStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE', 'HOLIDAY');

-- CreateEnum
CREATE TYPE "LeaveStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BomStatus" AS ENUM ('DRAFT', 'ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "WorkOrderStatus" AS ENUM ('DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QualityStatus" AS ENUM ('PENDING', 'PASSED', 'FAILED');

-- CreateEnum
CREATE TYPE "TradeDirection" AS ENUM ('IMPORT', 'EXPORT');

-- CreateEnum
CREATE TYPE "TradeStatus" AS ENUM ('DRAFT', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LcStatus" AS ENUM ('REQUESTED', 'OPENED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TradeDocumentStatus" AS ENUM ('PENDING', 'RECEIVED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

-- CreateTable
CREATE TABLE "feature_flags" (
    "businessId" TEXT NOT NULL,
    "moduleKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("businessId","moduleKey")
);

-- CreateTable
CREATE TABLE "storefront_themes" (
    "businessId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "storefront_themes_pkey" PRIMARY KEY ("businessId")
);

-- CreateTable
CREATE TABLE "integration_credential_references" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "kind" "IntegrationKind" NOT NULL,
    "adapter" TEXT NOT NULL,
    "status" "ProviderStatus" NOT NULL DEFAULT 'UNCONFIGURED',
    "credentialRef" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "lastCheckAt" TIMESTAMP(3),
    "lastCheckError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_credential_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "status" "WebhookStatus" NOT NULL DEFAULT 'RECEIVED',
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_scopes" (
    "staffId" TEXT NOT NULL,
    "assignedOnly" BOOLEAN NOT NULL DEFAULT false,
    "warehouseIds" TEXT[],
    "locationIds" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "staff_scopes_pkey" PRIMARY KEY ("staffId")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "PublishStatus" NOT NULL DEFAULT 'DRAFT',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "seoTitle" TEXT,
    "seoDescription" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_products" (
    "collectionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "collection_products_pkey" PRIMARY KEY ("collectionId","productId")
);

-- CreateTable
CREATE TABLE "product_reviews" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orderId" TEXT,
    "authorName" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "moderatedById" TEXT,
    "moderatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bundle_items" (
    "bundleVariantId" TEXT NOT NULL,
    "componentVariantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "bundle_items_pkey" PRIMARY KEY ("bundleVariantId","componentVariantId")
);

-- CreateTable
CREATE TABLE "product_restrictions" (
    "productId" TEXT NOT NULL,
    "blockedDistricts" TEXT[],
    "nonReturnable" BOOLEAN NOT NULL DEFAULT false,
    "complianceTags" TEXT[],
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_restrictions_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "traceability" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "batchNo" TEXT,
    "lotNo" TEXT,
    "expiryDate" DATE,
    "serialNo" TEXT,
    "warrantyMonths" INTEGER,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "goodsReceiptId" TEXT,
    "orderItemId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "traceability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_pages" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "PublishStatus" NOT NULL DEFAULT 'DRAFT',
    "showInFooter" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "seoTitle" TEXT,
    "seoDescription" TEXT,
    "publishedAt" TIMESTAMP(3),
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_risk_flags" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "status" "RiskFlagStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_risk_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_assignments" (
    "orderId" TEXT NOT NULL,
    "assigneeId" TEXT NOT NULL,
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_assignments_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "order_attributions" (
    "orderId" TEXT NOT NULL,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "referrer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_attributions_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" "PaymentTransactionKind" NOT NULL,
    "status" "PaymentTransactionStatus" NOT NULL DEFAULT 'PENDING',
    "amountMinor" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "providerRef" TEXT,
    "signatureVerified" BOOLEAN NOT NULL DEFAULT false,
    "detail" JSONB,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paymentId" TEXT,
    "returnId" TEXT,
    "posShiftId" TEXT,
    "method" "PaymentMethod" NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'PENDING',
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "amountMinor" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "providerRef" TEXT,
    "failure" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "requestedById" TEXT,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "method" "PaymentMethod" NOT NULL,
    "spentOn" DATE NOT NULL,
    "payee" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "recordedById" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "segment" JSONB NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduledAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_dispatches" (
    "dispatchId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,

    CONSTRAINT "campaign_dispatches_pkey" PRIMARY KEY ("dispatchId")
);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "conditions" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_runs" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "outboxEventId" TEXT NOT NULL,
    "succeeded" BOOLEAN NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_conversations" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "displayName" TEXT,
    "customerId" TEXT,
    "leadId" TEXT,
    "assigneeId" TEXT,
    "closedAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_messages" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "direction" "ChannelMessageDirection" NOT NULL,
    "externalId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "authorId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "fromWarehouseId" TEXT NOT NULL,
    "toWarehouseId" TEXT NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
    "note" TEXT,
    "createdById" TEXT,
    "dispatchedById" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "receivedById" TEXT,
    "receivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_items" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "stock_transfer_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_bills" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "purchaseOrderId" TEXT,
    "supplierRef" TEXT NOT NULL,
    "billDate" DATE NOT NULL,
    "dueDate" DATE,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "amountMinor" BIGINT NOT NULL,
    "paidMinor" BIGINT NOT NULL DEFAULT 0,
    "status" "BillStatus" NOT NULL DEFAULT 'UNPAID',
    "note" TEXT,
    "createdById" TEXT,
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "amountMinor" BIGINT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "paidOn" DATE NOT NULL,
    "reference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retail_locations" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "warehouseId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "retail_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_registers" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pos_registers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_shifts" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "registerId" TEXT NOT NULL,
    "cashierId" TEXT NOT NULL,
    "status" "ShiftStatus" NOT NULL DEFAULT 'OPEN',
    "openingFloatMinor" INTEGER NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expectedCashMinor" INTEGER,
    "countedCashMinor" INTEGER,
    "differenceMinor" INTEGER,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closeNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pos_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_sales" (
    "orderId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "tenderedMinor" INTEGER NOT NULL,
    "changeMinor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_sales_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "wholesale_accounts" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "priceListId" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "creditLimitMinor" BIGINT NOT NULL DEFAULT 0,
    "paymentTermsDays" INTEGER NOT NULL DEFAULT 0,
    "minOrderMinor" BIGINT NOT NULL DEFAULT 0,
    "balanceMinor" BIGINT NOT NULL DEFAULT 0,
    "status" "AccountStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wholesale_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_rules" (
    "id" TEXT NOT NULL,
    "priceListId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "minQty" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_ledger_entries" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" "CreditEntryKind" NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "amountMinor" BIGINT NOT NULL,
    "balanceAfterMinor" BIGINT NOT NULL,
    "orderId" TEXT,
    "method" "PaymentMethod",
    "reference" TEXT,
    "note" TEXT,
    "dueOn" DATE,
    "recordedById" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotes" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "salesRepId" TEXT,
    "status" "QuoteStatus" NOT NULL DEFAULT 'DRAFT',
    "validUntil" DATE,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "subtotalMinor" INTEGER NOT NULL DEFAULT 0,
    "taxMinor" INTEGER NOT NULL DEFAULT 0,
    "shippingMinor" INTEGER NOT NULL DEFAULT 0,
    "totalMinor" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "orderId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quote_items" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceMinor" INTEGER NOT NULL,
    "lineTotalMinor" INTEGER NOT NULL,

    CONSTRAINT "quote_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dealers" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "salesRepId" TEXT,
    "status" "AccountStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dealers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_reps" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "commissionBasisPoints" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_reps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "distribution_routes" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "salesRepId" TEXT,
    "weekdays" INTEGER[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "distribution_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "route_dealers" (
    "routeId" TEXT NOT NULL,
    "dealerId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "route_dealers_pkey" PRIMARY KEY ("routeId","dealerId")
);

-- CreateTable
CREATE TABLE "commission_entries" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "salesRepId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "baseMinor" INTEGER NOT NULL,
    "basisPoints" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "status" "CommissionStatus" NOT NULL DEFAULT 'ACCRUED',
    "approvedById" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commission_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_accounts" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "LedgerAccountType" NOT NULL,
    "parentId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_mappings" (
    "businessId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "account_mappings_pkey" PRIMARY KEY ("businessId","key")
);

-- CreateTable
CREATE TABLE "fiscal_periods" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "status" "PeriodStatus" NOT NULL DEFAULT 'OPEN',
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fiscal_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "entryDate" DATE NOT NULL,
    "memo" TEXT NOT NULL,
    "status" "JournalStatus" NOT NULL DEFAULT 'DRAFT',
    "sourceType" TEXT,
    "sourceId" TEXT,
    "reversalOfId" TEXT,
    "createdById" TEXT,
    "postedById" TEXT,
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "debitMinor" BIGINT NOT NULL DEFAULT 0,
    "creditMinor" BIGINT NOT NULL DEFAULT 0,
    "memo" TEXT,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_lines" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "lineDate" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "amountMinor" BIGINT NOT NULL,
    "importKey" TEXT NOT NULL,
    "journalLineId" TEXT,
    "matchedById" TEXT,
    "matchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employees" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "phoneE164" TEXT,
    "email" TEXT,
    "departmentId" TEXT,
    "designation" TEXT,
    "joinedOn" DATE,
    "leftOn" DATE,
    "status" "EmployeeStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "checkIn" TIMESTAMP(3),
    "checkOut" TIMESTAMP(3),
    "note" TEXT,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leave_requests" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "leaveType" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "reason" TEXT,
    "status" "LeaveStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "boms" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "outputQty" INTEGER NOT NULL DEFAULT 1,
    "status" "BomStatus" NOT NULL DEFAULT 'DRAFT',
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "boms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bom_items" (
    "id" TEXT NOT NULL,
    "bomId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "bom_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_orders" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "bomId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "plannedQty" INTEGER NOT NULL,
    "producedQty" INTEGER NOT NULL DEFAULT 0,
    "rejectedQty" INTEGER NOT NULL DEFAULT 0,
    "status" "WorkOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "qualityStatus" "QualityStatus" NOT NULL DEFAULT 'PENDING',
    "materialCostMinor" BIGINT NOT NULL DEFAULT 0,
    "otherCostMinor" BIGINT NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "work_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_order_materials" (
    "id" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "plannedQty" INTEGER NOT NULL,
    "consumedQty" INTEGER NOT NULL DEFAULT 0,
    "unitCostMinor" INTEGER,

    CONSTRAINT "work_order_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_export_shipments" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "status" "TradeStatus" NOT NULL DEFAULT 'DRAFT',
    "supplierId" TEXT,
    "purchaseOrderId" TEXT,
    "counterparty" TEXT,
    "expectedOn" DATE,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "goodsValueMinor" BIGINT NOT NULL DEFAULT 0,
    "fxRate" DECIMAL(18,6),
    "landedAppliedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "import_export_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lc_document_references" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "shipmentId" TEXT,
    "lcNumber" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "amountMinor" BIGINT NOT NULL,
    "issuedOn" DATE,
    "expiresOn" DATE,
    "status" "LcStatus" NOT NULL DEFAULT 'REQUESTED',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lc_document_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_documents" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reference" TEXT,
    "status" "TradeDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "documentDate" DATE,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trade_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "landed_cost_items" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "amountMinor" BIGINT NOT NULL,
    "note" TEXT,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "landed_cost_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_chains" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_chains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_steps" (
    "id" TEXT NOT NULL,
    "chainId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "roleId" TEXT,
    "userId" TEXT,

    CONSTRAINT "approval_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "chainId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "currentPosition" INTEGER NOT NULL DEFAULT 1,
    "requestedById" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_decisions" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "approved" BOOLEAN NOT NULL,
    "note" TEXT,
    "decidedById" TEXT NOT NULL,
    "onBehalfOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_delegations" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "toUserId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_delegations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_credential_references_businessId_kind_adapter_key" ON "integration_credential_references"("businessId", "kind", "adapter");

-- CreateIndex
CREATE INDEX "webhook_events_businessId_status_createdAt_idx" ON "webhook_events"("businessId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_provider_externalId_key" ON "webhook_events"("provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "collections_businessId_slug_key" ON "collections"("businessId", "slug");

-- CreateIndex
CREATE INDEX "collection_products_productId_idx" ON "collection_products"("productId");

-- CreateIndex
CREATE INDEX "product_reviews_businessId_status_createdAt_idx" ON "product_reviews"("businessId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "product_reviews_userId_idx" ON "product_reviews"("userId");

-- CreateIndex
CREATE INDEX "product_reviews_orderId_idx" ON "product_reviews"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "product_reviews_productId_userId_key" ON "product_reviews"("productId", "userId");

-- CreateIndex
CREATE INDEX "bundle_items_componentVariantId_idx" ON "bundle_items"("componentVariantId");

-- CreateIndex
CREATE INDEX "traceability_businessId_expiryDate_idx" ON "traceability"("businessId", "expiryDate");

-- CreateIndex
CREATE INDEX "traceability_variantId_idx" ON "traceability"("variantId");

-- CreateIndex
CREATE INDEX "traceability_warehouseId_idx" ON "traceability"("warehouseId");

-- CreateIndex
CREATE INDEX "traceability_goodsReceiptId_idx" ON "traceability"("goodsReceiptId");

-- CreateIndex
CREATE INDEX "traceability_orderItemId_idx" ON "traceability"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "traceability_businessId_serialNo_key" ON "traceability"("businessId", "serialNo");

-- CreateIndex
CREATE UNIQUE INDEX "content_pages_businessId_slug_key" ON "content_pages"("businessId", "slug");

-- CreateIndex
CREATE INDEX "order_risk_flags_businessId_status_idx" ON "order_risk_flags"("businessId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "order_risk_flags_orderId_kind_key" ON "order_risk_flags"("orderId", "kind");

-- CreateIndex
CREATE INDEX "order_assignments_assigneeId_idx" ON "order_assignments"("assigneeId");

-- CreateIndex
CREATE INDEX "order_attributions_utmCampaign_idx" ON "order_attributions"("utmCampaign");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_idempotencyKey_key" ON "payment_transactions"("idempotencyKey");

-- CreateIndex
CREATE INDEX "payment_transactions_provider_providerRef_idx" ON "payment_transactions"("provider", "providerRef");

-- CreateIndex
CREATE INDEX "payment_transactions_paymentId_idx" ON "payment_transactions"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_idempotencyKey_key" ON "refunds"("idempotencyKey");

-- CreateIndex
CREATE INDEX "refunds_orderId_idx" ON "refunds"("orderId");

-- CreateIndex
CREATE INDEX "refunds_paymentId_idx" ON "refunds"("paymentId");

-- CreateIndex
CREATE INDEX "refunds_returnId_idx" ON "refunds"("returnId");

-- CreateIndex
CREATE INDEX "refunds_posShiftId_idx" ON "refunds"("posShiftId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_businessId_number_key" ON "refunds"("businessId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_businessId_name_key" ON "expense_categories"("businessId", "name");

-- CreateIndex
CREATE INDEX "expenses_businessId_spentOn_idx" ON "expenses"("businessId", "spentOn");

-- CreateIndex
CREATE INDEX "expenses_categoryId_idx" ON "expenses"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_businessId_number_key" ON "expenses"("businessId", "number");

-- CreateIndex
CREATE INDEX "campaigns_businessId_status_createdAt_idx" ON "campaigns"("businessId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_businessId_name_key" ON "campaigns"("businessId", "name");

-- CreateIndex
CREATE INDEX "campaign_dispatches_campaignId_idx" ON "campaign_dispatches"("campaignId");

-- CreateIndex
CREATE INDEX "automation_rules_businessId_event_active_idx" ON "automation_rules"("businessId", "event", "active");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_businessId_name_key" ON "automation_rules"("businessId", "name");

-- CreateIndex
CREATE INDEX "automation_runs_outboxEventId_idx" ON "automation_runs"("outboxEventId");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_ruleId_outboxEventId_key" ON "automation_runs"("ruleId", "outboxEventId");

-- CreateIndex
CREATE INDEX "channel_conversations_businessId_lastMessageAt_idx" ON "channel_conversations"("businessId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "channel_conversations_customerId_idx" ON "channel_conversations"("customerId");

-- CreateIndex
CREATE INDEX "channel_conversations_leadId_idx" ON "channel_conversations"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_conversations_businessId_provider_externalId_key" ON "channel_conversations"("businessId", "provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_messages_conversationId_externalId_key" ON "channel_messages"("conversationId", "externalId");

-- CreateIndex
CREATE INDEX "stock_transfers_businessId_status_idx" ON "stock_transfers"("businessId", "status");

-- CreateIndex
CREATE INDEX "stock_transfers_fromWarehouseId_idx" ON "stock_transfers"("fromWarehouseId");

-- CreateIndex
CREATE INDEX "stock_transfers_toWarehouseId_idx" ON "stock_transfers"("toWarehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_businessId_number_key" ON "stock_transfers"("businessId", "number");

-- CreateIndex
CREATE INDEX "stock_transfer_items_variantId_idx" ON "stock_transfer_items"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_items_transferId_variantId_key" ON "stock_transfer_items"("transferId", "variantId");

-- CreateIndex
CREATE INDEX "supplier_bills_businessId_status_dueDate_idx" ON "supplier_bills"("businessId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "supplier_bills_purchaseOrderId_idx" ON "supplier_bills"("purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_bills_businessId_number_key" ON "supplier_bills"("businessId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_bills_supplierId_supplierRef_key" ON "supplier_bills"("supplierId", "supplierRef");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_idempotencyKey_key" ON "supplier_payments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "supplier_payments_billId_idx" ON "supplier_payments"("billId");

-- CreateIndex
CREATE INDEX "retail_locations_warehouseId_idx" ON "retail_locations"("warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "retail_locations_businessId_code_key" ON "retail_locations"("businessId", "code");

-- CreateIndex
CREATE INDEX "pos_registers_locationId_idx" ON "pos_registers"("locationId");

-- CreateIndex
CREATE UNIQUE INDEX "pos_registers_businessId_code_key" ON "pos_registers"("businessId", "code");

-- CreateIndex
CREATE INDEX "pos_shifts_registerId_status_idx" ON "pos_shifts"("registerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "pos_shifts_businessId_number_key" ON "pos_shifts"("businessId", "number");

-- CreateIndex
CREATE INDEX "pos_sales_shiftId_idx" ON "pos_sales"("shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "wholesale_accounts_customerId_key" ON "wholesale_accounts"("customerId");

-- CreateIndex
CREATE INDEX "wholesale_accounts_businessId_status_idx" ON "wholesale_accounts"("businessId", "status");

-- CreateIndex
CREATE INDEX "wholesale_accounts_priceListId_idx" ON "wholesale_accounts"("priceListId");

-- CreateIndex
CREATE INDEX "price_rules_variantId_idx" ON "price_rules"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "price_rules_priceListId_variantId_minQty_key" ON "price_rules"("priceListId", "variantId", "minQty");

-- CreateIndex
CREATE UNIQUE INDEX "credit_ledger_entries_idempotencyKey_key" ON "credit_ledger_entries"("idempotencyKey");

-- CreateIndex
CREATE INDEX "credit_ledger_entries_accountId_createdAt_idx" ON "credit_ledger_entries"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "credit_ledger_entries_orderId_idx" ON "credit_ledger_entries"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_orderId_key" ON "quotes"("orderId");

-- CreateIndex
CREATE INDEX "quotes_accountId_status_idx" ON "quotes"("accountId", "status");

-- CreateIndex
CREATE INDEX "quotes_salesRepId_idx" ON "quotes"("salesRepId");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_businessId_number_key" ON "quotes"("businessId", "number");

-- CreateIndex
CREATE INDEX "quote_items_variantId_idx" ON "quote_items"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "quote_items_quoteId_variantId_key" ON "quote_items"("quoteId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "dealers_accountId_key" ON "dealers"("accountId");

-- CreateIndex
CREATE INDEX "dealers_salesRepId_idx" ON "dealers"("salesRepId");

-- CreateIndex
CREATE UNIQUE INDEX "dealers_businessId_code_key" ON "dealers"("businessId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sales_reps_userId_key" ON "sales_reps"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "sales_reps_businessId_code_key" ON "sales_reps"("businessId", "code");

-- CreateIndex
CREATE INDEX "distribution_routes_salesRepId_idx" ON "distribution_routes"("salesRepId");

-- CreateIndex
CREATE UNIQUE INDEX "distribution_routes_businessId_code_key" ON "distribution_routes"("businessId", "code");

-- CreateIndex
CREATE INDEX "route_dealers_dealerId_idx" ON "route_dealers"("dealerId");

-- CreateIndex
CREATE UNIQUE INDEX "commission_entries_orderId_key" ON "commission_entries"("orderId");

-- CreateIndex
CREATE INDEX "commission_entries_salesRepId_status_idx" ON "commission_entries"("salesRepId", "status");

-- CreateIndex
CREATE INDEX "accounting_accounts_parentId_idx" ON "accounting_accounts"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_accounts_businessId_code_key" ON "accounting_accounts"("businessId", "code");

-- CreateIndex
CREATE INDEX "account_mappings_accountId_idx" ON "account_mappings"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_periods_businessId_startsOn_key" ON "fiscal_periods"("businessId", "startsOn");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_reversalOfId_key" ON "journal_entries"("reversalOfId");

-- CreateIndex
CREATE INDEX "journal_entries_businessId_entryDate_idx" ON "journal_entries"("businessId", "entryDate");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_businessId_number_key" ON "journal_entries"("businessId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_businessId_sourceType_sourceId_key" ON "journal_entries"("businessId", "sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "journal_lines_entryId_idx" ON "journal_lines"("entryId");

-- CreateIndex
CREATE INDEX "journal_lines_accountId_idx" ON "journal_lines"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_journalLineId_key" ON "bank_statement_lines"("journalLineId");

-- CreateIndex
CREATE INDEX "bank_statement_lines_accountId_lineDate_idx" ON "bank_statement_lines"("accountId", "lineDate");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_accountId_importKey_key" ON "bank_statement_lines"("accountId", "importKey");

-- CreateIndex
CREATE UNIQUE INDEX "departments_businessId_name_key" ON "departments"("businessId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "employees_userId_key" ON "employees"("userId");

-- CreateIndex
CREATE INDEX "employees_departmentId_idx" ON "employees"("departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "employees_businessId_code_key" ON "employees"("businessId", "code");

-- CreateIndex
CREATE INDEX "attendance_businessId_day_idx" ON "attendance"("businessId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_employeeId_day_key" ON "attendance"("employeeId", "day");

-- CreateIndex
CREATE INDEX "leave_requests_businessId_status_idx" ON "leave_requests"("businessId", "status");

-- CreateIndex
CREATE INDEX "leave_requests_employeeId_idx" ON "leave_requests"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "boms_variantId_version_key" ON "boms"("variantId", "version");

-- CreateIndex
CREATE INDEX "bom_items_variantId_idx" ON "bom_items"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "bom_items_bomId_variantId_key" ON "bom_items"("bomId", "variantId");

-- CreateIndex
CREATE INDEX "work_orders_businessId_status_idx" ON "work_orders"("businessId", "status");

-- CreateIndex
CREATE INDEX "work_orders_bomId_idx" ON "work_orders"("bomId");

-- CreateIndex
CREATE INDEX "work_orders_warehouseId_idx" ON "work_orders"("warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "work_orders_businessId_number_key" ON "work_orders"("businessId", "number");

-- CreateIndex
CREATE INDEX "work_order_materials_variantId_idx" ON "work_order_materials"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "work_order_materials_workOrderId_variantId_key" ON "work_order_materials"("workOrderId", "variantId");

-- CreateIndex
CREATE INDEX "import_export_shipments_businessId_status_idx" ON "import_export_shipments"("businessId", "status");

-- CreateIndex
CREATE INDEX "import_export_shipments_supplierId_idx" ON "import_export_shipments"("supplierId");

-- CreateIndex
CREATE INDEX "import_export_shipments_purchaseOrderId_idx" ON "import_export_shipments"("purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "import_export_shipments_businessId_number_key" ON "import_export_shipments"("businessId", "number");

-- CreateIndex
CREATE INDEX "lc_document_references_shipmentId_idx" ON "lc_document_references"("shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "lc_document_references_businessId_lcNumber_key" ON "lc_document_references"("businessId", "lcNumber");

-- CreateIndex
CREATE INDEX "trade_documents_shipmentId_idx" ON "trade_documents"("shipmentId");

-- CreateIndex
CREATE INDEX "landed_cost_items_shipmentId_idx" ON "landed_cost_items"("shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "approval_chains_businessId_name_key" ON "approval_chains"("businessId", "name");

-- CreateIndex
CREATE INDEX "approval_steps_roleId_idx" ON "approval_steps"("roleId");

-- CreateIndex
CREATE INDEX "approval_steps_userId_idx" ON "approval_steps"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "approval_steps_chainId_position_key" ON "approval_steps"("chainId", "position");

-- CreateIndex
CREATE INDEX "approval_requests_businessId_status_createdAt_idx" ON "approval_requests"("businessId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "approval_requests_chainId_idx" ON "approval_requests"("chainId");

-- CreateIndex
CREATE UNIQUE INDEX "approval_requests_businessId_number_key" ON "approval_requests"("businessId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_requestId_position_key" ON "approval_decisions"("requestId", "position");

-- CreateIndex
CREATE INDEX "approval_delegations_fromUserId_idx" ON "approval_delegations"("fromUserId");

-- CreateIndex
CREATE INDEX "approval_delegations_toUserId_idx" ON "approval_delegations"("toUserId");

-- AddForeignKey
ALTER TABLE "feature_flags" ADD CONSTRAINT "feature_flags_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storefront_themes" ADD CONSTRAINT "storefront_themes_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_credential_references" ADD CONSTRAINT "integration_credential_references_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_scopes" ADD CONSTRAINT "staff_scopes_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bundle_items" ADD CONSTRAINT "bundle_items_bundleVariantId_fkey" FOREIGN KEY ("bundleVariantId") REFERENCES "product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bundle_items" ADD CONSTRAINT "bundle_items_componentVariantId_fkey" FOREIGN KEY ("componentVariantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_restrictions" ADD CONSTRAINT "product_restrictions_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "goods_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "order_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_pages" ADD CONSTRAINT "content_pages_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_risk_flags" ADD CONSTRAINT "order_risk_flags_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_risk_flags" ADD CONSTRAINT "order_risk_flags_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_assignments" ADD CONSTRAINT "order_assignments_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_attributions" ADD CONSTRAINT "order_attributions_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "return_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_posShiftId_fkey" FOREIGN KEY ("posShiftId") REFERENCES "pos_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expense_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_dispatches" ADD CONSTRAINT "campaign_dispatches_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "message_dispatches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_dispatches" ADD CONSTRAINT "campaign_dispatches_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "automation_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "outbox_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_conversations" ADD CONSTRAINT "channel_conversations_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_conversations" ADD CONSTRAINT "channel_conversations_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_conversations" ADD CONSTRAINT "channel_conversations_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_messages" ADD CONSTRAINT "channel_messages_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_messages" ADD CONSTRAINT "channel_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "channel_conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_fromWarehouseId_fkey" FOREIGN KEY ("fromWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_toWarehouseId_fkey" FOREIGN KEY ("toWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "stock_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_billId_fkey" FOREIGN KEY ("billId") REFERENCES "supplier_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_locations" ADD CONSTRAINT "retail_locations_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_locations" ADD CONSTRAINT "retail_locations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_registers" ADD CONSTRAINT "pos_registers_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_registers" ADD CONSTRAINT "pos_registers_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "retail_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_registerId_fkey" FOREIGN KEY ("registerId") REFERENCES "pos_registers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "pos_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wholesale_accounts" ADD CONSTRAINT "wholesale_accounts_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wholesale_accounts" ADD CONSTRAINT "wholesale_accounts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wholesale_accounts" ADD CONSTRAINT "wholesale_accounts_priceListId_fkey" FOREIGN KEY ("priceListId") REFERENCES "price_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_priceListId_fkey" FOREIGN KEY ("priceListId") REFERENCES "price_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_ledger_entries" ADD CONSTRAINT "credit_ledger_entries_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_ledger_entries" ADD CONSTRAINT "credit_ledger_entries_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "wholesale_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_ledger_entries" ADD CONSTRAINT "credit_ledger_entries_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "wholesale_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_salesRepId_fkey" FOREIGN KEY ("salesRepId") REFERENCES "sales_reps"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dealers" ADD CONSTRAINT "dealers_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dealers" ADD CONSTRAINT "dealers_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "wholesale_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dealers" ADD CONSTRAINT "dealers_salesRepId_fkey" FOREIGN KEY ("salesRepId") REFERENCES "sales_reps"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_reps" ADD CONSTRAINT "sales_reps_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_reps" ADD CONSTRAINT "sales_reps_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_routes" ADD CONSTRAINT "distribution_routes_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_routes" ADD CONSTRAINT "distribution_routes_salesRepId_fkey" FOREIGN KEY ("salesRepId") REFERENCES "sales_reps"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_dealers" ADD CONSTRAINT "route_dealers_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "distribution_routes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_dealers" ADD CONSTRAINT "route_dealers_dealerId_fkey" FOREIGN KEY ("dealerId") REFERENCES "dealers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_salesRepId_fkey" FOREIGN KEY ("salesRepId") REFERENCES "sales_reps"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_accounts" ADD CONSTRAINT "accounting_accounts_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_accounts" ADD CONSTRAINT "accounting_accounts_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "accounting_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_mappings" ADD CONSTRAINT "account_mappings_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_mappings" ADD CONSTRAINT "account_mappings_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounting_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounting_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounting_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_journalLineId_fkey" FOREIGN KEY ("journalLineId") REFERENCES "journal_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "boms" ADD CONSTRAINT "boms_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "boms" ADD CONSTRAINT "boms_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_items" ADD CONSTRAINT "bom_items_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "boms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_items" ADD CONSTRAINT "bom_items_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "boms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_order_materials" ADD CONSTRAINT "work_order_materials_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_order_materials" ADD CONSTRAINT "work_order_materials_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_export_shipments" ADD CONSTRAINT "import_export_shipments_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_export_shipments" ADD CONSTRAINT "import_export_shipments_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_export_shipments" ADD CONSTRAINT "import_export_shipments_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lc_document_references" ADD CONSTRAINT "lc_document_references_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lc_document_references" ADD CONSTRAINT "lc_document_references_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "import_export_shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "import_export_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landed_cost_items" ADD CONSTRAINT "landed_cost_items_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landed_cost_items" ADD CONSTRAINT "landed_cost_items_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "import_export_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_chains" ADD CONSTRAINT "approval_chains_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "approval_chains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "approval_chains"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- B. CHECK constraints and partial unique indexes
-- ---------------------------------------------------------------------------
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_rating_check" CHECK ("rating" BETWEEN 1 AND 5);
ALTER TABLE "bundle_items" ADD CONSTRAINT "bundle_items_component_check" CHECK ("quantity" > 0 AND "bundleVariantId" <> "componentVariantId");
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_quantity_check" CHECK ("quantity" >= 0 AND ("serialNo" IS NULL OR "quantity" <= 1));
ALTER TABLE "traceability" ADD CONSTRAINT "traceability_identity_check" CHECK ("serialNo" IS NOT NULL OR "batchNo" IS NOT NULL);
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_honest_check" CHECK ("status" <> 'SUCCEEDED' OR "providerRef" IS NOT NULL);
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_amount_check" CHECK ("amountMinor" >= 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_check" CHECK ("amountMinor" > 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_method_check" CHECK ("method" IN ('CASH', 'BANK', 'GATEWAY'));
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_completed_check" CHECK (("status" = 'SUCCEEDED') = ("completedAt" IS NOT NULL));
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_gateway_check" CHECK ("status" <> 'SUCCEEDED' OR "method" <> 'GATEWAY' OR "providerRef" IS NOT NULL);
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_amount_check" CHECK ("amountMinor" > 0 AND "method" IN ('CASH', 'BANK'));
ALTER TABLE "integration_credential_references" ADD CONSTRAINT "integration_refs_honest_check" CHECK ("status" NOT IN ('SANDBOX', 'ACTIVE') OR ("credentialRef" IS NOT NULL AND "verifiedAt" IS NOT NULL));
ALTER TABLE "integration_credential_references" ADD CONSTRAINT "integration_refs_credential_name_check" CHECK ("credentialRef" IS NULL OR "credentialRef" ~ '^[A-Z][A-Z0-9_]{2,79}$');
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_warehouses_check" CHECK ("fromWarehouseId" <> "toWarehouseId");
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_quantity_check" CHECK ("quantity" > 0 AND "receivedQty" BETWEEN 0 AND "quantity");
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_amount_check" CHECK ("amountMinor" > 0 AND "paidMinor" BETWEEN 0 AND "amountMinor");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_amount_check" CHECK ("amountMinor" > 0 AND "method" IN ('CASH', 'BANK'));
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_float_check" CHECK ("openingFloatMinor" >= 0);
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_closed_check" CHECK (
  ("status" = 'OPEN' AND "closedAt" IS NULL)
  OR ("status" = 'CLOSED' AND "closedAt" IS NOT NULL AND "countedCashMinor" IS NOT NULL AND "expectedCashMinor" IS NOT NULL
      AND "differenceMinor" IS NOT NULL AND "differenceMinor" = "countedCashMinor" - "expectedCashMinor"));
CREATE UNIQUE INDEX "pos_shifts_one_open_per_register" ON "pos_shifts"("registerId") WHERE "status" = 'OPEN';
CREATE UNIQUE INDEX "pos_shifts_one_open_per_cashier" ON "pos_shifts"("businessId", "cashierId") WHERE "status" = 'OPEN';
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_change_check" CHECK ("tenderedMinor" >= 0 AND "changeMinor" BETWEEN 0 AND "tenderedMinor");
ALTER TABLE "wholesale_accounts" ADD CONSTRAINT "wholesale_accounts_limits_check" CHECK ("creditLimitMinor" >= 0 AND "minOrderMinor" >= 0 AND "paymentTermsDays" BETWEEN 0 AND 365);
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_values_check" CHECK ("minQty" >= 1 AND "amountMinor" >= 0);
ALTER TABLE "credit_ledger_entries" ADD CONSTRAINT "credit_ledger_entries_sign_check" CHECK (
  ("kind" = 'CHARGE' AND "amountMinor" > 0) OR ("kind" IN ('PAYMENT', 'RETURN') AND "amountMinor" < 0) OR ("kind" = 'ADJUSTMENT' AND "amountMinor" <> 0));
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_values_check" CHECK ("quantity" > 0 AND "unitPriceMinor" >= 0 AND "lineTotalMinor" >= 0);
ALTER TABLE "sales_reps" ADD CONSTRAINT "sales_reps_commission_check" CHECK ("commissionBasisPoints" BETWEEN 0 AND 10000);
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_values_check" CHECK ("basisPoints" BETWEEN 0 AND 10000 AND "amountMinor" >= 0 AND ("status" <> 'PAID' OR "paidAt" IS NOT NULL));
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_dates_check" CHECK ("endsOn" >= "startsOn" AND (("status" = 'CLOSED') = ("closedAt" IS NOT NULL)));
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_side_check" CHECK ("debitMinor" >= 0 AND "creditMinor" >= 0 AND (("debitMinor" > 0) <> ("creditMinor" > 0)));
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posted_check" CHECK (("status" = 'POSTED') = ("postedAt" IS NOT NULL));
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_match_check" CHECK ("amountMinor" <> 0 AND (("journalLineId" IS NULL) = ("matchedAt" IS NULL)));
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_dates_check" CHECK ("endsOn" >= "startsOn");
ALTER TABLE "boms" ADD CONSTRAINT "boms_values_check" CHECK ("outputQty" > 0 AND "version" > 0);
CREATE UNIQUE INDEX "boms_one_active_per_variant" ON "boms"("variantId") WHERE "status" = 'ACTIVE';
ALTER TABLE "bom_items" ADD CONSTRAINT "bom_items_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_values_check" CHECK ("plannedQty" > 0 AND "producedQty" >= 0 AND "rejectedQty" >= 0 AND "materialCostMinor" >= 0 AND "otherCostMinor" >= 0);
ALTER TABLE "work_order_materials" ADD CONSTRAINT "work_order_materials_values_check" CHECK ("plannedQty" > 0 AND "consumedQty" >= 0);
ALTER TABLE "import_export_shipments" ADD CONSTRAINT "import_export_shipments_values_check" CHECK ("goodsValueMinor" >= 0 AND ("fxRate" IS NULL OR "fxRate" > 0));
ALTER TABLE "lc_document_references" ADD CONSTRAINT "lc_document_references_amount_check" CHECK ("amountMinor" > 0);
ALTER TABLE "landed_cost_items" ADD CONSTRAINT "landed_cost_items_amount_check" CHECK ("amountMinor" > 0);
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_approver_check" CHECK ("position" >= 1 AND (("roleId" IS NULL) <> ("userId" IS NULL)));
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_dates_check" CHECK ("endsOn" >= "startsOn" AND "fromUserId" <> "toUserId");

-- ---------------------------------------------------------------------------
-- C. Immutability. reject_append_only_mutation() exists since the Gate 6 migration.
-- ---------------------------------------------------------------------------
CREATE TRIGGER payment_transactions_append_only BEFORE UPDATE OR DELETE ON "payment_transactions" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
CREATE TRIGGER credit_ledger_entries_append_only BEFORE UPDATE OR DELETE ON "credit_ledger_entries" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
CREATE TRIGGER supplier_payments_append_only BEFORE UPDATE OR DELETE ON "supplier_payments" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
CREATE TRIGGER approval_decisions_append_only BEFORE UPDATE OR DELETE ON "approval_decisions" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
CREATE TRIGGER automation_runs_append_only BEFORE UPDATE OR DELETE ON "automation_runs" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
CREATE TRIGGER channel_messages_append_only BEFORE UPDATE OR DELETE ON "channel_messages" FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();

-- Expenses: never deleted; the only change allowed is voiding once.
CREATE FUNCTION guard_expense() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expenses rows are never deleted (void the expense instead)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."voidedAt" IS NOT NULL OR NEW."voidedAt" IS NULL
     OR (to_jsonb(NEW) - ARRAY['voidedAt', 'voidedById', 'voidReason', 'updatedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['voidedAt', 'voidedById', 'voidReason', 'updatedAt']) THEN
    RAISE EXCEPTION 'expenses can only be voided once; other changes are rejected' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER expenses_guard BEFORE UPDATE OR DELETE ON "expenses" FOR EACH ROW EXECUTE FUNCTION guard_expense();

-- Refunds: never deleted; amount, order, method and currency never change; SUCCEEDED is final.
CREATE FUNCTION guard_refund() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'refunds rows are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'SUCCEEDED' OR NEW."amountMinor" <> OLD."amountMinor" OR NEW."orderId" <> OLD."orderId" OR NEW."method" <> OLD."method" OR NEW."currency" <> OLD."currency" THEN
    RAISE EXCEPTION 'refund % can no longer change that way', OLD."number" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER refunds_guard BEFORE UPDATE OR DELETE ON "refunds" FOR EACH ROW EXECUTE FUNCTION guard_refund();

-- POS shifts: never deleted; a closed shift is final.
CREATE FUNCTION guard_pos_shift() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" = 'CLOSED' THEN
    RAISE EXCEPTION 'pos_shifts % is closed or cannot be deleted', OLD."number" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER pos_shifts_guard BEFORE UPDATE OR DELETE ON "pos_shifts" FOR EACH ROW EXECUTE FUNCTION guard_pos_shift();

-- Journal entries start as DRAFT; posting needs a balanced entry of two or more lines outside a closed
-- period; a posted entry never changes (corrections are reversals).
CREATE FUNCTION guard_journal_entry() RETURNS trigger AS $$
DECLARE
  total_debit NUMERIC;
  total_credit NUMERIC;
  line_count INT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'journal entries are created as DRAFT and then posted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'journal entry % is posted and can no longer change (reverse it)', OLD."number" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW."status" = 'POSTED' THEN
    SELECT COALESCE(sum("debitMinor"), 0), COALESCE(sum("creditMinor"), 0), count(*) INTO total_debit, total_credit, line_count
    FROM "journal_lines" WHERE "entryId" = NEW."id";
    IF line_count < 2 OR total_debit <> total_credit THEN
      RAISE EXCEPTION 'journal entry % is not balanced (debit %, credit %)', NEW."number", total_debit, total_credit USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "fiscal_periods" p WHERE p."businessId" = NEW."businessId" AND p."status" = 'CLOSED' AND NEW."entryDate" BETWEEN p."startsOn" AND p."endsOn") THEN
      RAISE EXCEPTION 'the fiscal period for % is closed', NEW."entryDate" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER journal_entries_guard BEFORE INSERT OR UPDATE OR DELETE ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION guard_journal_entry();

CREATE FUNCTION guard_journal_line() RETURNS trigger AS $$
DECLARE
  parent_id TEXT;
  parent_status TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    parent_id := NEW."entryId";
  ELSE
    parent_id := OLD."entryId";
  END IF;
  -- Locking the parent serializes line changes with a concurrent posting.
  SELECT "status"::text INTO parent_status FROM "journal_entries" WHERE "id" = parent_id FOR UPDATE;
  IF parent_status = 'POSTED' THEN
    RAISE EXCEPTION 'journal_lines of a posted entry can no longer change (% rejected)', TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."entryId" <> OLD."entryId" THEN
    RAISE EXCEPTION 'journal_lines cannot move between entries' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER journal_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "journal_lines" FOR EACH ROW EXECUTE FUNCTION guard_journal_line();

-- Supplier bills: never deleted; a void bill is final; once paid in part, amount and supplier are fixed.
CREATE FUNCTION guard_supplier_bill() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'supplier_bills rows are never deleted (void the bill instead)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'VOID' OR (OLD."paidMinor" > 0 AND (NEW."amountMinor" <> OLD."amountMinor" OR NEW."supplierId" <> OLD."supplierId" OR NEW."status" = 'VOID')) THEN
    RAISE EXCEPTION 'supplier bill % can no longer change that way', OLD."number" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER supplier_bills_guard BEFORE UPDATE OR DELETE ON "supplier_bills" FOR EACH ROW EXECUTE FUNCTION guard_supplier_bill();

-- ---------------------------------------------------------------------------
-- D. Roles (idempotent). Owner permissions always come from code, so the owner row is not touched.
-- A role whose key already exists, custom or not, is left exactly as it is. store_admin gains only
-- permissions that did not exist before this migration, so anything the owner removed stays removed.
-- Ids come from the database generator, as everywhere else in raw SQL (gen_random_uuid()).
-- ---------------------------------------------------------------------------
INSERT INTO "roles" ("id", "businessId", "key", "name", "description", "isSystem", "permissions", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, b."id", 'accountant', 'Accountant', 'General ledger, bank matching, payables and period close.', true, ARRAY['orders.view', 'payments.view', 'invoices.view', 'finance.view', 'payables.view', 'payables.manage', 'purchasing.view', 'accounting.view', 'accounting.manage', 'accounting.post', 'accounting.close', 'reports.view', 'reports.export']::text[], now(), now()
FROM "businesses" b
ON CONFLICT ("businessId", "key") DO NOTHING;

INSERT INTO "roles" ("id", "businessId", "key", "name", "description", "isSystem", "permissions", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, b."id", 'hr_manager', 'HR manager', 'Employees, attendance and leave.', true, ARRAY['hr.view', 'hr.manage', 'hr.approve']::text[], now(), now()
FROM "businesses" b
ON CONFLICT ("businessId", "key") DO NOTHING;

INSERT INTO "roles" ("id", "businessId", "key", "name", "description", "isSystem", "permissions", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, b."id", 'pos_cashier', 'POS cashier', 'Sells at the till and runs their own shift.', true, ARRAY['catalog.view', 'inventory.view', 'pos.sell']::text[], now(), now()
FROM "businesses" b
ON CONFLICT ("businessId", "key") DO NOTHING;

INSERT INTO "roles" ("id", "businessId", "key", "name", "description", "isSystem", "permissions", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, b."id", 'sales_representative', 'Sales representative', 'Wholesale quotes, dealers and routes.', true, ARRAY['catalog.view', 'inventory.view', 'wholesale.view', 'distribution.view']::text[], now(), now()
FROM "businesses" b
ON CONFLICT ("businessId", "key") DO NOTHING;

UPDATE "roles" r
SET "permissions" = r."permissions" || (SELECT array_agg(p ORDER BY p) FROM unnest(ARRAY['inventory.transfer', 'orders.assign', 'reviews.manage', 'automation.manage', 'channels.manage', 'payables.view', 'payables.manage', 'pos.sell', 'pos.manage', 'wholesale.view', 'wholesale.manage', 'wholesale.credit', 'distribution.view', 'distribution.manage', 'commissions.approve', 'accounting.view', 'accounting.manage', 'accounting.post', 'accounting.close', 'hr.view', 'hr.manage', 'hr.approve', 'production.view', 'production.manage', 'trade.view', 'trade.manage', 'approvals.view', 'approvals.request', 'approvals.decide', 'approvals.manage']::text[]) AS p WHERE p <> ALL (r."permissions")),
    "updatedAt" = now()
WHERE r."key" = 'store_admin' AND r."isSystem"
  AND EXISTS (SELECT 1 FROM unnest(ARRAY['inventory.transfer', 'orders.assign', 'reviews.manage', 'automation.manage', 'channels.manage', 'payables.view', 'payables.manage', 'pos.sell', 'pos.manage', 'wholesale.view', 'wholesale.manage', 'wholesale.credit', 'distribution.view', 'distribution.manage', 'commissions.approve', 'accounting.view', 'accounting.manage', 'accounting.post', 'accounting.close', 'hr.view', 'hr.manage', 'hr.approve', 'production.view', 'production.manage', 'trade.view', 'trade.manage', 'approvals.view', 'approvals.request', 'approvals.decide', 'approvals.manage']::text[]) AS p WHERE p <> ALL (r."permissions"));

COMMIT;
