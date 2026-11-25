-- Recreated 2026-11-25 from the database: this migration was applied to the shared database on
-- 2026-10-19 but its folder was never committed. Product editor fields (discounts, video, merchandising).

-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('FLAT', 'PERCENT');

-- CreateEnum
CREATE TYPE "FrequentlyBoughtMode" AS ENUM ('PRODUCTS', 'CATEGORY');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('THUMBNAIL', 'GALLERY', 'VARIANT', 'META_IMAGE', 'SPEC_PDF');

-- CreateEnum
CREATE TYPE "StockDisplay" AS ENUM ('QUANTITY', 'TEXT', 'HIDDEN');

-- CreateEnum
CREATE TYPE "VideoProvider" AS ENUM ('YOUTUBE', 'VIMEO', 'DAILYMOTION');

-- DropIndex
DROP INDEX "product_media_productId_sortOrder_idx";

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "clubPoints" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "codEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "discountEndsAt" TIMESTAMP(3),
ADD COLUMN     "discountStartsAt" TIMESTAMP(3),
ADD COLUMN     "discountType" "DiscountType",
ADD COLUMN     "discountValue" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "externalButtonText" TEXT,
ADD COLUMN     "externalUrl" TEXT,
ADD COLUMN     "frequentlyBoughtCategoryId" TEXT,
ADD COLUMN     "frequentlyBoughtMode" "FrequentlyBoughtMode" NOT NULL DEFAULT 'PRODUCTS',
ADD COLUMN     "isFeatured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isRefundable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "isTodaysDeal" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "minPurchaseQty" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "shippingDays" INTEGER,
ADD COLUMN     "shortDescription" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "stockDisplay" "StockDisplay" NOT NULL DEFAULT 'QUANTITY',
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "unit" TEXT NOT NULL DEFAULT 'Pc',
ADD COLUMN     "videoProvider" "VideoProvider",
ADD COLUMN     "videoUrl" TEXT;

-- AlterTable
ALTER TABLE "product_media" ADD COLUMN     "kind" "MediaKind" NOT NULL DEFAULT 'GALLERY';

-- CreateTable
CREATE TABLE "product_frequently_bought" (
    "productId" TEXT NOT NULL,
    "relatedProductId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_frequently_bought_pkey" PRIMARY KEY ("productId","relatedProductId")
);

-- CreateIndex
CREATE INDEX "product_frequently_bought_relatedProductId_idx" ON "product_frequently_bought"("relatedProductId" ASC);

-- CreateIndex
CREATE INDEX "product_media_productId_kind_sortOrder_idx" ON "product_media"("productId" ASC, "kind" ASC, "sortOrder" ASC);

-- AddForeignKey
ALTER TABLE "product_frequently_bought" ADD CONSTRAINT "product_frequently_bought_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_frequently_bought" ADD CONSTRAINT "product_frequently_bought_relatedProductId_fkey" FOREIGN KEY ("relatedProductId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_frequentlyBoughtCategoryId_fkey" FOREIGN KEY ("frequentlyBoughtCategoryId") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
