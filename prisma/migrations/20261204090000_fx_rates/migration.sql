-- CreateTable
CREATE TABLE "FxRate" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "rate" DECIMAL(24,12) NOT NULL,
    "observedOn" DATE NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FxRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FxRate_base_quote_observedOn_idx" ON "FxRate"("base", "quote", "observedOn");

-- CreateIndex
CREATE UNIQUE INDEX "FxRate_provider_base_quote_observedOn_key" ON "FxRate"("provider", "base", "quote", "observedOn");

