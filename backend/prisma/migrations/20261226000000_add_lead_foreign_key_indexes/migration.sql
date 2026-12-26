-- Deleting a lead makes the database look for the rows that point at it. These three had no index that starts with
-- leadId, so each deleted lead read the whole table. Indexes only: no data changes.
CREATE INDEX IF NOT EXISTS "AiRepCall_leadId_idx" ON "AiRepCall"("leadId");
CREATE INDEX IF NOT EXISTS "AiRepMessage_leadId_idx" ON "AiRepMessage"("leadId");
CREATE INDEX IF NOT EXISTS "CommunicationLog_leadId_idx" ON "CommunicationLog"("leadId");
