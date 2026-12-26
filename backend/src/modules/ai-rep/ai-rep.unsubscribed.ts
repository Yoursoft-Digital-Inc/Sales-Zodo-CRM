// An unsubscribe through the link in an email is put on the timeline of each lead the AI had emailed at that address, so the
// Results tab counts it also when no run is active. It blocks nothing: the do-not-email list does that.

import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { logEvent } from './ai-rep.events';
import { withTenantLock } from './ai-rep.lock';

export async function recordLinkUnsubscribe(tenantId: string, email: string): Promise<void> {
  const address = email.trim().toLowerCase();
  if (!address) return;
  await withTenantLock(tenantId, 'link-unsubscribe', async () => {
    // Once for a lead, however often the button is pressed, and not again when a run already stopped for it.
    const runs = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT e."id" FROM "AiRepEnrollment" e JOIN "Lead" l ON l."id" = e."leadId"
      WHERE e."tenantId" = ${tenantId} AND lower(btrim(l."email")) = ${address}
        AND EXISTS (SELECT 1 FROM "AiRepEvent" s WHERE s."tenantId" = ${tenantId} AND s."enrollmentId" = e."id" AND s.type = 'EMAIL_SENT')
        AND NOT EXISTS (SELECT 1 FROM "AiRepEvent" o WHERE o."tenantId" = ${tenantId} AND o."enrollmentId" = e."id"
          AND ((o.type = 'OPT_OUT' AND o.channel = 'EMAIL') OR (o.type = 'STOPPED' AND o.metadata->>'outcome' = 'OPTED_OUT'
            AND (o.metadata->>'reason' ILIKE '%not to be emailed%' OR o.metadata->>'reason' ILIKE '%do-not-email%'))))`);
    for (const { id } of runs) {
      const run = await prisma.aiRepEnrollment.findFirst({ where: { id, tenantId } });
      if (run) await logEvent(run, 'OPT_OUT', 'The lead unsubscribed with the link in an email: no more email will be sent to this address', { channel: 'EMAIL', metadata: { via: 'unsubscribe_link' } });
    }
  });
}
