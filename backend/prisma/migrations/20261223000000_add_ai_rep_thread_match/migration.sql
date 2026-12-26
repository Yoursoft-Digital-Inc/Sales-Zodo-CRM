-- Phase 4 D3: reply matching by thread. Off by default. The mailbox poller now keeps the message ids of an incoming email's
-- References header (In-Reply-To was already kept in "threadId"); when the switch is on, a reply that answers an AI email is
-- linked to its lead by those headers, even when it comes from another address (a colleague, a personal account).
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "threadMatchEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Email" ADD COLUMN IF NOT EXISTS "referenceIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
