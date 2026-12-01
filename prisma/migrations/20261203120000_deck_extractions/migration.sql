-- Additive only: two new tables for reviewing charter decks, no change to existing ones.

-- CreateTable
CREATE TABLE "DeckExtraction" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storageKey" TEXT,
    "link" TEXT,
    "contentHash" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "parser" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "content" JSONB NOT NULL,
    "mapping" JSONB NOT NULL,
    "createdById" TEXT,
    "createdBy" TEXT,
    "appliedBy" TEXT,
    "appliedAt" TIMESTAMP(3),
    "importRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeckExtraction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeckExtractionItem" (
    "id" TEXT NOT NULL,
    "extractionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "slide" INTEGER,
    "subject" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "current" TEXT,
    "incoming" TEXT,
    "status" TEXT NOT NULL,
    "decision" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "DeckExtractionItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeckExtraction_storageKey_key" ON "DeckExtraction"("storageKey");

-- CreateIndex
CREATE INDEX "DeckExtraction_createdAt_idx" ON "DeckExtraction"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeckExtractionItem_extractionId_key_key" ON "DeckExtractionItem"("extractionId", "key");

-- AddForeignKey
ALTER TABLE "DeckExtractionItem" ADD CONSTRAINT "DeckExtractionItem_extractionId_fkey" FOREIGN KEY ("extractionId") REFERENCES "DeckExtraction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
