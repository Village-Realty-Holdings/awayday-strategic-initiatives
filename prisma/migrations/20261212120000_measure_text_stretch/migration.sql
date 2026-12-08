-- A measure's figures as the slide words them, and its stretch target.
-- Additive only: four nullable columns. No existing row is rewritten.

-- AlterTable
ALTER TABLE "InitiativeMeasure" ADD COLUMN     "baselineText" TEXT,
ADD COLUMN     "stretch" DOUBLE PRECISION,
ADD COLUMN     "stretchText" TEXT,
ADD COLUMN     "targetText" TEXT;
