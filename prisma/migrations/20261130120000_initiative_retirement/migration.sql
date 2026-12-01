-- Effective-date retirement for strategic initiatives, and the charter export
-- revision on plan versions and import runs.
--
-- Why a column rather than a new plan version or a delete: a retired SI keeps
-- its code, charter, monthly updates, comments, ELT asks and attachments, so
-- the reviews of the months it was live still show it with its history. The
-- importer previously deleted SIs missing from the deck; it now retires them.
--
-- Additive and backward compatible:
--   * three nullable columns and one index; no existing column, row or
--     constraint is changed, and no data is written;
--   * every existing SI keeps "retiredAt" NULL, so it stays active exactly as
--     today until an import or an admin sets an effective date;
--   * rolling back the code leaves the columns unused and harmless.
-- No access control or publication rule changes.

-- AlterTable
ALTER TABLE "Initiative" ADD COLUMN "retiredAt" TIMESTAMP(3),
ADD COLUMN "retiredReason" TEXT;

-- AlterTable
ALTER TABLE "PlanVersion" ADD COLUMN "sourceRevision" TEXT;

-- AlterTable
ALTER TABLE "ImportRun" ADD COLUMN "sourceRevision" TEXT;

-- CreateIndex
CREATE INDEX "Initiative_retiredAt_idx" ON "Initiative"("retiredAt");
