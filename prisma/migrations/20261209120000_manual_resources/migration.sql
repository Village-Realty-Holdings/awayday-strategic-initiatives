-- AlterTable
ALTER TABLE "ReviewSubmittedSource" ADD COLUMN     "ownerUserId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ReviewSubmittedSource_kind_ownerUserId_key" ON "ReviewSubmittedSource"("kind", "ownerUserId");

-- AddForeignKey
ALTER TABLE "ReviewSubmittedSource" ADD CONSTRAINT "ReviewSubmittedSource_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

