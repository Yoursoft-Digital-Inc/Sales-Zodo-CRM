-- Finding the mail of one sender, or of one thread, without reading the whole Email table (additive).
CREATE INDEX "Email_tenant_from_lower_idx" ON "Email"("tenantId", lower("fromAddress"));
CREATE INDEX "Email_referenceIds_idx" ON "Email" USING GIN ("referenceIds");
