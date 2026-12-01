-- Resources: a submitted source spans months (each version states one month's
-- values), files are deduplicated by the SHA-256 of their bytes, and admins
-- rank Resources by priority.

ALTER TABLE "ReviewSourceVersion" ADD COLUMN "periodId" TEXT;
UPDATE "ReviewSourceVersion" v SET "periodId" = s."periodId" FROM "ReviewSubmittedSource" s WHERE s."id" = v."sourceId";
ALTER TABLE "ReviewSourceVersion" ALTER COLUMN "periodId" SET NOT NULL;
ALTER TABLE "ReviewSourceVersion" ADD CONSTRAINT "ReviewSourceVersion_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "ReviewSourceVersion_periodId_createdAt_idx" ON "ReviewSourceVersion"("periodId", "createdAt");

ALTER TABLE "ReviewSourceVersion" ADD COLUMN "fileHash" TEXT;
CREATE UNIQUE INDEX "ReviewSourceVersion_fileHash_key" ON "ReviewSourceVersion"("fileHash");

ALTER TABLE "ReviewSubmittedSource" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 100;
-- Existing sources keep their order of creation.
UPDATE "ReviewSubmittedSource" s SET "priority" = r.rn FROM (SELECT "id", ROW_NUMBER() OVER (ORDER BY "createdAt") AS rn FROM "ReviewSubmittedSource") r WHERE r."id" = s."id";
CREATE INDEX "ReviewSubmittedSource_priority_idx" ON "ReviewSubmittedSource"("priority");

ALTER TABLE "ReviewSubmittedSource" DROP CONSTRAINT "ReviewSubmittedSource_periodId_fkey";
DROP INDEX "ReviewSubmittedSource_periodId_createdAt_idx";
ALTER TABLE "ReviewSubmittedSource" DROP COLUMN "periodId";
