/**
 * QA 2 (round 11): ways around the round 9 fixes. Real database and the real re-engagement sweep and enroll; nothing is
 * sent. Tests named P4-R11-BUG-* are findings and fail until fixed; LIMIT-* record a consequence of an accepted rule.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

const d = dbEnabled() ? describe : describe.skip;
const DAY = 86_400_000;

d('QA R11: re-engagement rules', () => {
  jest.setTimeout(120_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { sweepReengagement } = require('../../src/modules/ai-rep/ai-rep.reengage');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const ago = (days: number) => new Date(Date.now() - days * DAY);

  beforeEach(async () => {
    await prisma.aiRepSettings.updateMany({ where: { tenantId: { in: owners.map((o) => o.tenantId) } }, data: { reengageEnabled: false } });
  });
  afterAll(async () => {
    for (const o of owners) {
      await prisma.salesCall.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
    }
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });

  async function tenant() {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', reengageEnabled: true, knowledge: { pitch: 'CRMs', callToAction: 'a call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] } },
    });
    return o;
  }
  async function finished(o: SeededOwner, lead: Record<string, unknown> = {}, row: Record<string, unknown> = {}) {
    const l = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'R', lastName: 'Lead', email: `r11-${randomUUID().slice(0, 8)}@reengage-qa.invalid`, status: 'NO_RESPONSE', assignedToId: o.employeeId, ...lead } });
    const e = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: l.id, ownerUserId: o.userId, status: 'COMPLETED', outcome: 'NO_RESPONSE', step: 2, startedAt: ago(105), endedAt: ago(100), reengageAllowed: true, ...row },
    });
    return { lead: l, e };
  }
  const started = async (p: { e: { id: string } }) => Boolean((await prisma.aiRepEnrollment.findUnique({ where: { id: p.e.id } })).reengagedAt);

  it('P4-R11-BUG-6: a colleague answered an AI meeting reminder after the run: not "anything received", so the lead is written to', async () => {
    const o = await tenant();
    const p = await finished(o);
    const messageId = `<rem-${randomUUID()}@ai.invalid>`;
    const reminder = await prisma.email.create({ data: { tenantId: o.tenantId, messageId, fromAddress: 'sam@ours.invalid', toAddresses: [{ email: p.lead.email }], subject: 'Reminder', folder: 'SENT', status: 'SENT', sentAt: ago(80) } });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: p.e.id, leadId: p.lead.id, type: 'MEETING_REMINDER', summary: 's', emailId: reminder.id, createdAt: ago(80) } });
    await prisma.email.create({ data: { tenantId: o.tenantId, fromAddress: 'boss@other.invalid', threadId: messageId, toAddresses: [], subject: 'Re: Reminder', bodyText: 'She has left the company.', folder: 'INBOX', status: 'RECEIVED', receivedAt: ago(79) } });
    await sweepReengagement(new Date());
    expect(await started(p)).toBe(false);
  });

  it('OK: a "Not Interested" call logged on a twin record rules the person out', async () => {
    const o = await tenant();
    const p = await finished(o);
    const twin = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'T', lastName: 'Win', email: ` ${p.lead.email.toUpperCase()} `, status: 'LOST' } });
    await prisma.salesCall.create({ data: { tenantId: o.tenantId, leadId: twin.id, outcome: 'Not Interested', createdAt: ago(3) } });
    await sweepReengagement(new Date());
    expect(await started(p)).toBe(false);
  });

  it('LIMIT: colleagues who share one company number count as one person: one "no" rules all of them out', async () => {
    const o = await tenant();
    const a = await finished(o, { phone: '+14165550199' });
    await finished(o, { phone: '+14165550199', status: 'LOST' }, { outcome: 'NOT_INTERESTED', reengageAllowed: false });
    await sweepReengagement(new Date());
    expect(await started(a)).toBe(false);
  });

  it('LIMIT: of several quiet colleagues who share one company number, only one is ever written to again', async () => {
    const o = await tenant();
    const rows = [];
    for (let i = 0; i < 4; i++) rows.push(await finished(o, { phone: '+14165550198' }));
    for (let i = 0; i < 3; i++) await sweepReengagement(new Date(Date.now() + i * 1.1 * DAY));
    expect((await Promise.all(rows.map(started))).filter(Boolean)).toHaveLength(1);
  });
});
