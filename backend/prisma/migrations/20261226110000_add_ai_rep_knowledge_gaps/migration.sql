-- Phase 4 D4: questions the AI could not answer. Off by default. One row per business and question; how often it was
-- asked is counted from the HANDOVER events that name it (metadata.gapId).
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "knowledgeGapsEnabled" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS "AiRepKnowledgeGap" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "askedAgain" BOOLEAN NOT NULL DEFAULT false,
    "firstAskedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAskedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiRepKnowledgeGap_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_rep_knowledge_gap_tenant_key" ON "AiRepKnowledgeGap"("tenantId", "key");
CREATE INDEX IF NOT EXISTS "ai_rep_knowledge_gap_status_idx" ON "AiRepKnowledgeGap"("tenantId", "status", "lastAskedAt");
