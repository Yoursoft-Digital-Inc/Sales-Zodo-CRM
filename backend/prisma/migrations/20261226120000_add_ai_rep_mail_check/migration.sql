-- AI Sales Rep: which received emails have been checked for a request to stop (additive).
CREATE TABLE "AiRepMailCheck" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL DEFAULT '',
    "verdict" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiRepMailCheck_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_rep_mail_check_email_key" ON "AiRepMailCheck"("tenantId", "emailId");
