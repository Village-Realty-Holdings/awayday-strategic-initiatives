-- My Sources v2: submitted sources with versions, and per-field decisions. Additive only.
-- CreateTable
CREATE TABLE "ReviewSubmittedSource" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdById" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewSubmittedSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewSourceVersion" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "originalFileId" TEXT,
    "screenshotFileId" TEXT,
    "markdown" TEXT,
    "markdownFrom" TEXT NOT NULL,
    "values" TEXT,
    "contentHash" TEXT NOT NULL,
    "note" TEXT,
    "via" TEXT NOT NULL,
    "submittedById" TEXT,
    "submittedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewSourceVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewFieldDecision" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewFieldDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReviewSubmittedSource_periodId_createdAt_idx" ON "ReviewSubmittedSource"("periodId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewSourceVersion_sourceId_version_key" ON "ReviewSourceVersion"("sourceId", "version");

-- CreateIndex
CREATE INDEX "ReviewFieldDecision_versionId_idx" ON "ReviewFieldDecision"("versionId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewFieldDecision_periodId_field_key" ON "ReviewFieldDecision"("periodId", "field");

-- AddForeignKey
ALTER TABLE "ReviewSubmittedSource" ADD CONSTRAINT "ReviewSubmittedSource_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewSourceVersion" ADD CONSTRAINT "ReviewSourceVersion_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ReviewSubmittedSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewFieldDecision" ADD CONSTRAINT "ReviewFieldDecision_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewFieldDecision" ADD CONSTRAINT "ReviewFieldDecision_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "ReviewSourceVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

