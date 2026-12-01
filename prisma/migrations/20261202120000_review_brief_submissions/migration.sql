-- Additive only: one new table, no change to existing ones.

-- CreateTable
CREATE TABLE "ReviewBriefSubmission" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "warnings" INTEGER NOT NULL DEFAULT 0,
    "via" TEXT NOT NULL,
    "submittedById" TEXT,
    "submittedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewBriefSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReviewBriefSubmission_periodId_createdAt_idx" ON "ReviewBriefSubmission"("periodId", "createdAt");

-- AddForeignKey
ALTER TABLE "ReviewBriefSubmission" ADD CONSTRAINT "ReviewBriefSubmission_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;
