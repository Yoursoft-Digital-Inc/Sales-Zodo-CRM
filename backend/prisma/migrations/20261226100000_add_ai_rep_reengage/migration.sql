-- Phase 4 D5: re-engagement. Off by default. A run that ends with no response while the switch is on may be marked as
-- allowed to start again after a quiet period, once per lead; the columns below hold that. Nothing is changed for runs
-- that ended earlier (they stay not allowed).
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "reengageEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "reengageAfterDays" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "AiRepEnrollment" ADD COLUMN IF NOT EXISTS "reengagedAt" TIMESTAMP(3);
ALTER TABLE "AiRepEnrollment" ADD COLUMN IF NOT EXISTS "reengageAllowed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiRepEnrollment" ADD COLUMN IF NOT EXISTS "reengageCheckAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "ai_rep_enrollment_reengage_idx" ON "AiRepEnrollment"("tenantId", "reengageAllowed", "endedAt");
