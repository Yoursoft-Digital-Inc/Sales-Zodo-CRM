-- Phase 4 D1: best time to call. Off by default; when on, a missed call is retried at the hour this business's leads answer most
-- (from its own answered calls, once there are at least 50), else at the other half of the day as before.
ALTER TABLE "AiRepSettings" ADD COLUMN IF NOT EXISTS "bestCallTimeEnabled" BOOLEAN NOT NULL DEFAULT false;
