-- Phase 4 D2: intro variants. Off by default (introTest is null). When the owner switches the test on, new leads are split
-- evenly between two versions of the first-email instruction; the Results tab shows each version's reply rate, and the
-- owner picks the version to keep once each has at least 100 sends.
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "introTest" JSONB;
ALTER TABLE "AiRepEnrollment" ADD COLUMN IF NOT EXISTS "introVariant" TEXT;
ALTER TABLE "AiRepEnrollment" ADD COLUMN IF NOT EXISTS "introTestId" TEXT;
CREATE INDEX IF NOT EXISTS "ai_rep_enrollment_intro_test_idx" ON "AiRepEnrollment"("tenantId", "introTestId", "introVariant");
