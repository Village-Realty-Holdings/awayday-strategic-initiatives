-- Review brief: the month's sources, the sources each section cites, and uploaded source files.
-- Additive only: three new tables, no change to existing ones.
-- CreateTable
CREATE TABLE "ReviewSource" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "location" TEXT,
    "retrieved" DATE,
    "covers" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewCitation" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ReviewCitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewSourceFile" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT,
    "size" INTEGER,
    "uploadedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewSourceFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewSource_periodId_key_key" ON "ReviewSource"("periodId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewCitation_periodId_scope_sourceKey_key" ON "ReviewCitation"("periodId", "scope", "sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewSourceFile_storageKey_key" ON "ReviewSourceFile"("storageKey");

-- CreateIndex
CREATE INDEX "ReviewSourceFile_periodId_idx" ON "ReviewSourceFile"("periodId");

-- AddForeignKey
ALTER TABLE "ReviewSource" ADD CONSTRAINT "ReviewSource_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewCitation" ADD CONSTRAINT "ReviewCitation_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewSourceFile" ADD CONSTRAINT "ReviewSourceFile_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

