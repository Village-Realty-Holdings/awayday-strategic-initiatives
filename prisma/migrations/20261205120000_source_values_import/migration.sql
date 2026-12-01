-- Sources import: screenshots are no longer kept; a version records where its
-- values came from (the sender, or Claude reading the file); a field decision
-- may choose "SI App" (the automatic imports), which has no source version.
-- Both tables were added on this unreleased branch (20261204120000).

ALTER TABLE "ReviewSourceVersion" DROP COLUMN "screenshotFileId";
ALTER TABLE "ReviewSourceVersion" ADD COLUMN "valuesFrom" TEXT;
ALTER TABLE "ReviewSourceVersion" ADD COLUMN "valuesError" TEXT;
ALTER TABLE "ReviewSourceVersion" ADD COLUMN "valuesAt" TIMESTAMP(3);

ALTER TABLE "ReviewFieldDecision" ALTER COLUMN "versionId" DROP NOT NULL;
