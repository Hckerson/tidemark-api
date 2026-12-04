-- CreateEnum
CREATE TYPE "ClickIdKind" AS ENUM ('GCLID', 'FBCLID', 'TTCLID', 'MSCLKID', 'LI_FAT_ID');

-- CreateEnum
CREATE TYPE "MatchedBy" AS ENUM ('CLICK_ID', 'UTM_ID', 'UTM_NAME', 'NONE');

-- CreateEnum
CREATE TYPE "TouchPosition" AS ENUM ('ONLY', 'FIRST', 'MIDDLE', 'LAST');

-- AlterEnum
ALTER TYPE "ConnectionProvider" ADD VALUE 'INGEST_API';

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "lookbackDays" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "SpendDaily" ADD COLUMN     "claimedConversions" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "claimedRevenueMinor" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Sale" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "day" DATE NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "refundedMinor" BIGINT NOT NULL DEFAULT 0,
    "refundedAt" TIMESTAMP(3),
    "currency" TEXT NOT NULL,
    "reference" TEXT,
    "customerKey" TEXT NOT NULL,
    "startedByCampaignId" TEXT,
    "closedByCampaignId" TEXT,
    "attributedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Sale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Touchpoint" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "customerKey" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "clickIdKind" "ClickIdKind",
    "clickId" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmContent" TEXT,
    "utmTerm" TEXT,
    "utmId" TEXT,
    "campaignId" TEXT,
    "adId" TEXT,
    "matchedBy" "MatchedBy" NOT NULL DEFAULT 'NONE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Touchpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SaleAttribution" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "model" "AttributionModel" NOT NULL,
    "touchpointId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "adId" TEXT,
    "position" "TouchPosition" NOT NULL,
    "creditMinor" BIGINT NOT NULL,

    CONSTRAINT "SaleAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditDaily" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "connectionId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "model" "AttributionModel" NOT NULL,
    "currency" TEXT NOT NULL,
    "creditedMinor" BIGINT NOT NULL,
    "sales" INTEGER NOT NULL,

    CONSTRAINT "CreditDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestKey" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "IngestKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Sale_workspaceId_day_idx" ON "Sale"("workspaceId", "day");

-- CreateIndex
CREATE INDEX "Sale_workspaceId_customerKey_occurredAt_idx" ON "Sale"("workspaceId", "customerKey", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "Sale_connectionId_externalId_key" ON "Sale"("connectionId", "externalId");

-- CreateIndex
CREATE INDEX "Touchpoint_workspaceId_customerKey_occurredAt_idx" ON "Touchpoint"("workspaceId", "customerKey", "occurredAt");

-- CreateIndex
CREATE INDEX "Touchpoint_workspaceId_matchedBy_idx" ON "Touchpoint"("workspaceId", "matchedBy");

-- CreateIndex
CREATE UNIQUE INDEX "Touchpoint_workspaceId_externalId_key" ON "Touchpoint"("workspaceId", "externalId");

-- CreateIndex
CREATE INDEX "SaleAttribution_workspaceId_model_idx" ON "SaleAttribution"("workspaceId", "model");

-- CreateIndex
CREATE UNIQUE INDEX "SaleAttribution_saleId_model_touchpointId_key" ON "SaleAttribution"("saleId", "model", "touchpointId");

-- CreateIndex
CREATE UNIQUE INDEX "CreditDaily_workspaceId_date_connectionId_campaignId_model__key" ON "CreditDaily"("workspaceId", "date", "connectionId", "campaignId", "model", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "IngestKey_keyHash_key" ON "IngestKey"("keyHash");

-- CreateIndex
CREATE INDEX "IngestKey_connectionId_idx" ON "IngestKey"("connectionId");

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_startedByCampaignId_fkey" FOREIGN KEY ("startedByCampaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_closedByCampaignId_fkey" FOREIGN KEY ("closedByCampaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Touchpoint" ADD CONSTRAINT "Touchpoint_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Touchpoint" ADD CONSTRAINT "Touchpoint_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Touchpoint" ADD CONSTRAINT "Touchpoint_adId_fkey" FOREIGN KEY ("adId") REFERENCES "Ad"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleAttribution" ADD CONSTRAINT "SaleAttribution_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleAttribution" ADD CONSTRAINT "SaleAttribution_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleAttribution" ADD CONSTRAINT "SaleAttribution_touchpointId_fkey" FOREIGN KEY ("touchpointId") REFERENCES "Touchpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleAttribution" ADD CONSTRAINT "SaleAttribution_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleAttribution" ADD CONSTRAINT "SaleAttribution_adId_fkey" FOREIGN KEY ("adId") REFERENCES "Ad"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditDaily" ADD CONSTRAINT "CreditDaily_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditDaily" ADD CONSTRAINT "CreditDaily_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditDaily" ADD CONSTRAINT "CreditDaily_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestKey" ADD CONSTRAINT "IngestKey_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestKey" ADD CONSTRAINT "IngestKey_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestKey" ADD CONSTRAINT "IngestKey_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

