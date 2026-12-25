/**
 * Stop requests among several unread emails, and the outcome of a re-engaged run stopped by an opt-out.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  countTokens: jest.fn(async () => undefined),
  openai: () => ({
    chat: {
      completions: {
        create: jest.fn(async (args: any) => {
          const reply = String(args.messages[args.messages.length - 1].content).split('<reply>')[1]?.split('</reply>')[0] ?? '';
          if (reply.includes('UNREADABLE')) throw new Error('model down for this one');
          const out = { category: reply.includes('STOPNOW') ? 'unsubscribe' : 'question', summary: 'wrote', answer: { subject: 'Re: Hello', body: 'It is 10 dollars.' }, confident: true };
          return { usage: null, choices: [{ message: { content: JSON.stringify(out) } }] };
        }),
      },
    },
  }),
}));
const outbox: string[] = [];
jest.mock('../../src/modules/emails/emails.service', () => ({
  emailsService: { sendEmail: jest.fn(async (_t: string, _u: string, data: any) => { outbox.push(data.toAddresses[0].email); return { id: require('crypto').randomUUID() }; }) },
}));
jest.mock('../../src/modules/ai-rep/ai-rep.step-brain', () => ({ decideStep: jest.fn(async () => null) }));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
  ownerMailboxReady: jest.fn(async () => true),
}));

const d = dbEnabled() ? describe : describe.skip;

d('AI Rep P4: stop requests among unread emails', () => {
  jest.setTimeout(120_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');

  afterAll(async () => {
    for (const o of owners) await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => { outbox.length = 0; });

  async function world(enrollment: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6], knowledge: { pitch: 'CRMs', callToAction: 'a call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] } },
    });
    const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, assignedToId: o.employeeId, firstName: 'Lena', lastName: 'Lead', email: `lena-${randomUUID().slice(0, 8)}@acme-qa.com`, phone: '+14165550100' } });
    const row = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, ownerEmployeeId: o.employeeId, status: 'ACTIVE', step: 1, planStep: 1, startedAt: new Date('2026-12-02T00:00:00Z'), nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-20T00:00:00Z'), ...enrollment },
    });
    let minute = 0;
    const receive = (bodyText: string) =>
      prisma.email.create({ data: { tenantId: o.tenantId, mailboxOwnerUserId: o.userId, fromAddress: lead.email, toAddresses: [{ email: 'rep@ourco.test', name: '' }], subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date(Date.parse('2026-12-05T10:00:00Z') + 60_000 * minute++) } });
    const current = () => prisma.aiRepEnrollment.findUnique({ where: { id: row.id } });
    const run = () => processEnrollment(row.id, NOW);
    return { o, lead, receive, current, run };
  }

  it("the lead's own stop behind their newer message ends the run and nothing is answered", async () => {
    const w = await world();
    await w.receive('STOPNOW');
    await w.receive('what does it cost?');
    await w.run();
    expect(await w.current()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    expect(await prisma.emailSuppression.count({ where: { tenantId: w.o.tenantId, email: w.lead.email } })).toBe(1);
    expect(outbox).toEqual([]);
  });

  it('an earlier email that cannot be read hands the lead to a person and nothing is answered', async () => {
    const w = await world();
    await w.receive('UNREADABLE');
    await w.receive('what does it cost?');
    expect((await w.run()).detail).toBe('handover');
    expect((await w.current()).status).toBe('WAITING_HUMAN');
    expect(await prisma.notification.count({ where: { tenantId: w.o.tenantId } })).toBeGreaterThan(0);
    await w.run();
    expect(outbox).toEqual([]);
  });

  it('a re-engaged run stopped for an opted-out number is recorded as opted out', async () => {
    const at = new Date('2026-12-02T00:00:00Z');
    const w = await world({ step: 0, planStep: 0, nextActionAt: NOW, reengagedAt: at, startedAt: at });
    await prisma.aiRepSuppression.create({ data: { tenantId: w.o.tenantId, channel: 'SMS', value: '+14165550100', reason: 'OPT_OUT' } });
    expect((await w.run()).outcome).toBe('blocked');
    expect(await w.current()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    expect(outbox).toEqual([]);
  });
});
