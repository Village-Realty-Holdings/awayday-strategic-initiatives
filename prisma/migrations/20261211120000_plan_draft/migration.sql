-- The plan draft, its changes and published versions (design approved 2026-12-02),
-- plus the columns for the approved AI fallback (A) and draft assistant (B).
-- Additive only: new tables, nullable or defaulted columns, and one NOT NULL
-- dropped (ReviewChatThread.periodId). No existing row is rewritten.

-- AlterTable
ALTER TABLE "DeckExtraction" ADD COLUMN     "aiRunAt" TIMESTAMP(3),
ADD COLUMN     "aiRunBy" TEXT,
ADD COLUMN     "aiSummary" JSONB,
ADD COLUMN     "draftId" TEXT;

-- AlterTable
ALTER TABLE "DeckExtractionItem" ADD COLUMN     "changeId" TEXT,
ADD COLUMN     "evidence" JSONB,
ADD COLUMN     "origin" TEXT NOT NULL DEFAULT 'PARSER';

-- AlterTable
ALTER TABLE "ReviewChatThread" ADD COLUMN     "draftId" TEXT,
ALTER COLUMN "periodId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ReviewChatMessage" ADD COLUMN     "toolTrace" JSONB;

-- CreateTable
CREATE TABLE "PlanDraft" (
    "id" TEXT NOT NULL,
    "planVersionId" TEXT NOT NULL,
    "baseReleaseId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "nextSeq" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanChange" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "batchId" TEXT,
    "entity" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "source" TEXT NOT NULL,
    "deckExtractionId" TEXT,
    "deckItemKey" TEXT,
    "deckSlide" INTEGER,
    "restoredFromReleaseId" TEXT,
    "aiInferred" BOOLEAN NOT NULL DEFAULT false,
    "assistantMessageId" TEXT,
    "note" TEXT,
    "createdById" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    "undoneById" TEXT,
    "undoneBy" TEXT,
    "undoBatchId" TEXT,
    "releaseId" TEXT,

    CONSTRAINT "PlanChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanRelease" (
    "id" TEXT NOT NULL,
    "planVersionId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "throughSeq" INTEGER,
    "importRunId" TEXT,
    "restoredFromReleaseId" TEXT,
    "note" TEXT,
    "counts" JSONB,
    "publishedById" TEXT,
    "publishedBy" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanRelease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewChatStagedChange" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "messageId" TEXT,
    "entity" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT NOT NULL,
    "basis" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "changeId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewChatStagedChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlanDraft_planVersionId_key" ON "PlanDraft"("planVersionId");

-- CreateIndex
CREATE INDEX "PlanChange_draftId_entity_targetKey_field_idx" ON "PlanChange"("draftId", "entity", "targetKey", "field");

-- CreateIndex
CREATE INDEX "PlanChange_releaseId_idx" ON "PlanChange"("releaseId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanChange_draftId_seq_key" ON "PlanChange"("draftId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "PlanRelease_importRunId_key" ON "PlanRelease"("importRunId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanRelease_planVersionId_number_key" ON "PlanRelease"("planVersionId", "number");

-- CreateIndex
CREATE INDEX "ReviewChatStagedChange_threadId_status_idx" ON "ReviewChatStagedChange"("threadId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewChatThread_draftId_userId_key" ON "ReviewChatThread"("draftId", "userId");

-- A chat belongs to exactly one context: a review month or the plan draft.
-- Existing rows all have a periodId and no draftId, so they satisfy it.
-- (Prisma does not model check constraints; this one is kept by hand.)
ALTER TABLE "ReviewChatThread" ADD CONSTRAINT "ReviewChatThread_one_context" CHECK (("periodId" IS NULL) <> ("draftId" IS NULL));

-- AddForeignKey
ALTER TABLE "PlanDraft" ADD CONSTRAINT "PlanDraft_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanChange" ADD CONSTRAINT "PlanChange_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "PlanDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanChange" ADD CONSTRAINT "PlanChange_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "PlanRelease"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanRelease" ADD CONSTRAINT "PlanRelease_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChatStagedChange" ADD CONSTRAINT "ReviewChatStagedChange_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "ReviewChatThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- AddForeignKey (soft references made real while the columns are empty)
ALTER TABLE "PlanDraft" ADD CONSTRAINT "PlanDraft_baseReleaseId_fkey" FOREIGN KEY ("baseReleaseId") REFERENCES "PlanRelease"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanChange" ADD CONSTRAINT "PlanChange_restoredFromReleaseId_fkey" FOREIGN KEY ("restoredFromReleaseId") REFERENCES "PlanRelease"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeckExtraction" ADD CONSTRAINT "DeckExtraction_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "PlanDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChatThread" ADD CONSTRAINT "ReviewChatThread_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "PlanDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
