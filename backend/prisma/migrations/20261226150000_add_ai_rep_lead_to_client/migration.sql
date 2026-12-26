-- AI Sales Rep, from lead to client: research, the step after a call, feedback and making the client. Everything is off until switched on.
ALTER TABLE "AiRepSettings"
  ADD COLUMN IF NOT EXISTS "researchEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "continueAfterCallEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "feedbackEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "requireCallConsent" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "senderAddress" TEXT,
  ADD COLUMN IF NOT EXISTS "requireSenderAddress" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "announceRecording" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "convertMode" TEXT NOT NULL DEFAULT 'OFF';
ALTER TABLE "AiRepEnrollment"
  ADD COLUMN IF NOT EXISTS "research" JSONB,
  ADD COLUMN IF NOT EXISTS "researchTriedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closing" JSONB,
  ADD COLUMN IF NOT EXISTS "feedbackAskedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "feedbackAt" TIMESTAMP(3);
ALTER TABLE "AiRepMeeting" ADD COLUMN IF NOT EXISTS "followUpAt" TIMESTAMP(3);
ALTER TABLE "Lead"
  ADD COLUMN IF NOT EXISTS "callConsent" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "callConsentAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "callConsentSource" TEXT;
