-- AI Sales Rep: the mail checks and the unanswered questions go with their business, lead and email; a person's decision
-- about an email that cannot be read. Rows already left behind are removed first.
ALTER TABLE "AiRepMailCheck" ADD COLUMN "toldAt" TIMESTAMP(3), ADD COLUMN "decidedByUserId" TEXT, ADD COLUMN "decidedAt" TIMESTAMP(3);
ALTER TABLE "AiRepMailCheck" ALTER COLUMN "leadId" DROP NOT NULL;

-- A meeting guest who is not a lead had a made-up lead id.
UPDATE "AiRepMailCheck" SET "leadId" = NULL WHERE "leadId" LIKE 'meeting:%';
DELETE FROM "AiRepMailCheck" c WHERE NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = c."tenantId")
  OR NOT EXISTS (SELECT 1 FROM "Email" e WHERE e."id" = c."emailId")
  OR (c."leadId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Lead" l WHERE l."id" = c."leadId"));
DELETE FROM "AiRepKnowledgeGap" g WHERE NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = g."tenantId");

CREATE INDEX "ai_rep_mail_check_email_fk_idx" ON "AiRepMailCheck"("emailId");
CREATE INDEX "ai_rep_mail_check_lead_idx" ON "AiRepMailCheck"("leadId");
ALTER TABLE "AiRepMailCheck" ADD CONSTRAINT "AiRepMailCheck_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiRepMailCheck" ADD CONSTRAINT "AiRepMailCheck_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "Email"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiRepMailCheck" ADD CONSTRAINT "AiRepMailCheck_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiRepKnowledgeGap" ADD CONSTRAINT "AiRepKnowledgeGap_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
