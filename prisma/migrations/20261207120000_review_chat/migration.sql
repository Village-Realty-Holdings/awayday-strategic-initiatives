-- The review assistant: one private chat thread per admin per month, its
-- messages (plain text) and the suggestions Claude makes (accepted by an admin).

-- CreateTable
CREATE TABLE "ReviewChatThread" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewChatThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewChatMessage" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "attachments" JSONB,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewChatSuggestion" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "messageId" TEXT,
    "versionId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "scope" TEXT,
    "label" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "basis" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewChatSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewChatThread_periodId_userId_key" ON "ReviewChatThread"("periodId", "userId");

-- CreateIndex
CREATE INDEX "ReviewChatMessage_threadId_createdAt_idx" ON "ReviewChatMessage"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "ReviewChatSuggestion_threadId_status_idx" ON "ReviewChatSuggestion"("threadId", "status");

-- AddForeignKey
ALTER TABLE "ReviewChatThread" ADD CONSTRAINT "ReviewChatThread_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ReviewPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChatThread" ADD CONSTRAINT "ReviewChatThread_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChatMessage" ADD CONSTRAINT "ReviewChatMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "ReviewChatThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChatSuggestion" ADD CONSTRAINT "ReviewChatSuggestion_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "ReviewChatThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChatSuggestion" ADD CONSTRAINT "ReviewChatSuggestion_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "ReviewSourceVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

