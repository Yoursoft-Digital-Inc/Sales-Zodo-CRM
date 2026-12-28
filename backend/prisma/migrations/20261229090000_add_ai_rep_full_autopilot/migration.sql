-- AI Sales Rep, full autopilot: the AI goes on by itself and stops only for a complaint, a legal matter, a request for a person or a failure. Off until switched on.
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "fullAutopilot" BOOLEAN NOT NULL DEFAULT false;
