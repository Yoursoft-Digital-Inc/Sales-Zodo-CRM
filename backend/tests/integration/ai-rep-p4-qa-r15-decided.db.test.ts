/**
 * QA 2 (round 15): variations on the fix of P4-R12-BUG-4 (an email a person decided about is tried once more before every
 * contact). Harness as in ai-rep-p4-qa-r12-after-fixes.db.test.ts. Tests named P4-R15-BUG-* are findings and fail until fixed.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

let modelDown = false;
let slow: Promise<void> | null = null;
/** What the provider throws for a message containing FAILS: an HTTP status, or none for a lost connection. */
let failStatus: number | undefined = 400;
/** The next calls answered with a rate limit. */
let limited = 0;
/** The text of every email the model was asked to classify. */
const reads: string[] = [];
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  countTokens: jest.fn(async () => undefined),
  openai: () => ({
    chat: {
      completions: {
        create: jest.fn(async (args: any) => {
          const name = String(args.response_format?.json_schema?.name);
          const user = String(args.messages[args.messages.length - 1].content);
          let out: Record<string, unknown> = {};
          if (name === 'ai_rep_reply') {
            const reply = user.split('<reply>')[1].split('</reply>')[0].split('--- Earlier')[0];
            reads.push(reply);
            if (slow) await slow;
            if (modelDown) throw new Error('model down');
            if (limited > 0) { limited--; throw Object.assign(new Error('rate limit'), { status: 429 }); }
            if (reply.includes('FAILS')) throw Object.assign(new Error('provider error'), failStatus ? { status: failStatus } : {});
            const category = reply.includes('STOPNOW') ? 'unsubscribe' : reply.includes('AWAY') ? 'out_of_office' : 'question';
            out = { category, summary: 'wrote', answer: category === 'question' ? { subject: 'Re: Hello', body: 'It is 10 dollars.' } : null, confident: true };
          } else if (name === 'ai_rep_message_reply') out = { category: 'question', summary: 'asked', answer: 'It is 10 dollars.', confident: true, stopAll: false };
          else if (name === 'email_draft') out = { subject: 'Following up', body: 'Just checking in.' };
          return { usage: null, choices: [{ message: { content: JSON.stringify(out) } }] };
        }),
      },
    },
  }),
}));
const outbox: string[] = [];
jest.mock('../../src/modules/emails/emails.service', () => ({
  emailsService: {
    sendEmail: jest.fn(async (tenantId: string, userId: string, data: any) => {
      const { prisma } = require('../../src/config/database');
      outbox.push(data.toAddresses[0].email);
      const row = await prisma.email.create({ data: { tenantId, mailboxOwnerUserId: userId, messageId: `<s-${require('crypto').randomUUID()}@t>`, fromAddress: 'rep@ourco.test', toAddresses: data.toAddresses, subject: data.subject, bodyText: data.bodyText, status: 'SENT', folder: 'SENT' } });
      return { id: row.id };
    }),
  },
}));
const texts: string[] = [];
jest.mock('../../src/modules/ai-rep/messaging/messaging-send', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/messaging/messaging-send'),
  sendGuarded: jest.fn(async (p: any) => { texts.push(p.body); return { status: 'sent', message: { id: 'm' } }; }),
}));
jest.mock('../../src/modules/ai-rep/ai-rep.step-brain', () => ({ decideStep: jest.fn(async () => null) }));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
  ownerMailboxReady: jest.fn(async () => true),
}));

const d = dbEnabled() ? describe : describe.skip;

d('QA R15: variations on a person\'s decision (P4-R12-BUG-4)', () => {
  jest.setTimeout(120_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
  const { sendNotice } = require('../../src/modules/ai-rep/booking/notices');
  const { applyCallResult } = require('../../src/modules/ai-rep/ai-rep.call-results');
  const { STOP_READS_PER_TENANT_TICK } = require('../../src/modules/ai-rep/ai-rep.stop-gate');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');
  const DUE = new Date('2026-12-20T15:00:00Z');
  const after = (minutes: number, from = DUE) => new Date(from.getTime() + minutes * 60_000);

  afterAll(async () => {
    for (const o of owners) {
      await prisma.aiRepMailCheck.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.aiRepMeeting.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
    }
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => { outbox.length = 0; texts.length = 0; reads.length = 0; modelDown = false; slow = null; failStatus = 400; limited = 0; });

  async function world(enrollment: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6], knowledge: { pitch: 'CRMs', callToAction: 'a call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] }, ...settings },
    });
    const addLead = async () => {
      const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, assignedToId: o.employeeId, firstName: 'Lena', lastName: 'Lead', email: `lena-${randomUUID().slice(0, 8)}@acme-qa.com`, phone: '+14165550100' } });
      const row = await prisma.aiRepEnrollment.create({
        data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, ownerEmployeeId: o.employeeId, status: 'ACTIVE', step: 1, planStep: 1, product: 'Zodo CRM', startedAt: new Date('2026-12-02T00:00:00Z'), nextActionType: 'EMAIL', nextActionAt: DUE, ...enrollment },
      });
      return { lead, row };
    };
    const { lead, row } = await addLead();
    const messageId = `<ai-${randomUUID()}@t>`;
    const sent = await prisma.email.create({ data: { tenantId: o.tenantId, messageId, fromAddress: 'rep@ourco.test', toAddresses: [{ email: lead.email, name: '' }], subject: 'Hello', bodyText: 'Body', status: 'SENT', folder: 'SENT', mailboxOwnerUserId: o.userId } });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: row.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', emailId: sent.id, createdAt: new Date('2026-12-03T14:00:00Z') } });
    let minute = 0;
    const receive = (bodyText: string, from: string = lead.email, more: Record<string, unknown> = {}) =>
      prisma.email.create({ data: { tenantId: o.tenantId, mailboxOwnerUserId: o.userId, fromAddress: from, threadId: messageId, toAddresses: [{ email: 'rep@ourco.test', name: '' }], subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date(Date.parse('2026-12-05T10:00:00Z') + 60_000 * minute++), ...more } });
    const current = () => prisma.aiRepEnrollment.findUnique({ where: { id: row.id } });
    const run = (at: Date = DUE) => processEnrollment(row.id, at);
    const handledUpTo = (at: Date) => prisma.aiRepEnrollment.update({ where: { id: row.id }, data: { lastInboundAt: at } });
    const blocked = async () => (await prisma.emailSuppression.findMany({ where: { tenantId: o.tenantId } })).map((s: any) => s.email).sort();
    const actor = { userId: o.userId, employeeId: o.employeeId, roleName: 'Owner', isAdmin: true, system: true };
    const again = async () => {
      expect((await aiRepService.enroll(o.tenantId, [lead.id], actor))[0].enrolled).toBe(true);
      // As the clock of this test: the new run began just before DUE.
      await prisma.aiRepEnrollment.update({ where: { id: row.id }, data: { nextActionAt: DUE, startedAt: after(-1) } });
    };
    const notices = () => prisma.notification.findMany({ where: { tenantId: o.tenantId } });
    const meeting = (more: Record<string, unknown> = {}) =>
      prisma.aiRepMeeting.create({ data: { tenantId: o.tenantId, ownerUserId: o.userId, leadId: lead.id, enrollmentId: row.id, startsAt: after(600), endsAt: after(630), source: 'LINK', channel: 'EMAIL', guestName: 'Lena', guestEmail: lead.email, manageToken: randomUUID(), ...more } });
    return { o, lead, row, addLead, receive, current, run, handledUpTo, blocked, actor, again, notices, meeting };
  }
  type World = Awaited<ReturnType<typeof world>>;


  const checks = (w: World) => prisma.aiRepMailCheck.findMany({ where: { tenantId: w.o.tenantId }, orderBy: { createdAt: 'asc' } });
  const passes = async (w: World, n: number, from: Date = DUE, stepMinutes = 200) => {
    for (let i = 0; i < n; i++) await w.run(after(i * stepMinutes, from));
  };
  const pauseResume = async (w: World) => {
    await aiRepService.pause(w.o.tenantId, w.row.id, w.actor);
    await aiRepService.resume(w.o.tenantId, w.row.id, w.actor);
    // As the clock of this test: due again now (resume writes the machine's own time).
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { nextActionAt: DUE } });
  };
  const old = async (w: World) => { await w.handledUpTo(after(0, NOW)); };


  /** Emails the model cannot read, held, told, and then a person resumes. */
  async function decidedWorld(mails: string[], status: number | undefined = 500, asNewReplies = false) {
    const w = await world();
    await old(w);
    failStatus = status;
    for (const [i, text] of mails.entries()) await w.receive(text, undefined, { receivedAt: after(i) });
    // Old mail of an earlier time (read by the check before a contact), or replies the run has not handled yet.
    if (!asNewReplies) await w.handledUpTo(after(60));
    await passes(w, 4);
    await pauseResume(w);
    const rows = await checks(w);
    expect(rows.some((c: any) => c.decidedAt)).toBe(true);
    const readBeforeResume = [...reads];
    reads.length = 0;
    return Object.assign(w, { readBeforeResume });
  }

  it('the model is back right after the resume: the stop is read and nothing is sent', async () => {
    const w = await world();
    await old(w);
    modelDown = true;
    await w.receive('STOPNOW');
    await passes(w, 4);
    await pauseResume(w);
    modelDown = false;
    await w.run(after(601));
    expect(outbox).toEqual([]);
  });

  it('the same when the lead is added again instead of resumed', async () => {
    const w = await world();
    await old(w);
    modelDown = true;
    await w.receive('STOPNOW');
    await passes(w, 4);
    await aiRepService.stop(w.o.tenantId, w.row.id, w.actor);
    await w.again();
    modelDown = false;
    await w.run(after(601));
    expect(outbox).toEqual([]);
  });

  it('still down after the resume: the person\'s decision counts and the lead is contacted', async () => {
    const w = await decidedWorld(['FAILS one they could not read']);
    modelDown = true;
    await w.run(after(3000)); // the reply itself is passed over
    await w.run(after(3010));
    expect(outbox).toHaveLength(1);
  });

  it.each([['replies not handled yet', true], ['mail of an earlier time', false]] as const)(
    'P4-R15-BUG-1: the newest email always fails (500) and an older one is readable, after a resume (%s): the older one is read and the lead is not held for ever',
    async (_name, asNewReplies) => {
      const w = await decidedWorld(['thanks, send me the details', 'FAILS this one never reads'], 500, asNewReplies);
      for (let i = 0; i < 8; i++) await w.run(after(3000 + i * 200));
      // The older one may be read before the resume or after it; either way it has been read, and the lead moves on.
      expect([...w.readBeforeResume, ...reads].some((t) => t.includes('send me the details'))).toBe(true);
      const older = await prisma.email.findFirst({ where: { tenantId: w.o.tenantId, bodyText: { contains: 'send me the details' } } });
      expect(await prisma.aiRepMailCheck.findFirst({ where: { tenantId: w.o.tenantId, emailId: older.id } })).toMatchObject({ verdict: 'CLEAR' });
      expect(outbox).toContain(w.lead.email);
    },
  );

  it('P4-R15-BUG-2: the newest decided email fails again and an older readable one says stop', async () => {
    const w = await world();
    await old(w);
    modelDown = true;
    await w.receive('STOPNOW', undefined, { receivedAt: after(1) });
    await w.run();
    await w.receive('FAILS this one never reads', undefined, { receivedAt: after(2) });
    // Both are mail the run has handled: read newest first by the check before a contact.
    await w.handledUpTo(after(60));
    await w.run(after(200));
    // A day later the owner is told again, now about both emails.
    await prisma.notification.updateMany({ where: { tenantId: w.o.tenantId }, data: { createdAt: after(-60 * 48, new Date()) } });
    await w.run(after(400));
    await w.run(after(401));
    await prisma.notification.updateMany({ where: { tenantId: w.o.tenantId }, data: { createdAt: after(-60 * 48, new Date()) } });
    await w.run(after(402));
    await pauseResume(w);
    const decided = await prisma.aiRepMailCheck.count({ where: { tenantId: w.o.tenantId, decidedAt: { not: null } } });
    expect(decided).toBe(2);
    modelDown = false;
    failStatus = 500;
    await w.run(after(3000));
    expect(outbox).toEqual([]);
  });

  it('a lead the owner has not been told about is not decided by a resume, and stays held', async () => {
    const w = await world();
    const two = await w.addLead();
    await old(w);
    await prisma.aiRepEnrollment.update({ where: { id: two.row.id }, data: { lastInboundAt: NOW } });
    modelDown = true;
    await w.receive('one');
    await w.receive('two', two.lead.email);
    await w.run();
    await processEnrollment(two.row.id, DUE);
    await aiRepService.pause(w.o.tenantId, two.row.id, w.actor);
    await aiRepService.resume(w.o.tenantId, two.row.id, w.actor);
    const row = await prisma.aiRepMailCheck.findFirst({ where: { tenantId: w.o.tenantId, leadId: two.lead.id } });
    expect(row).toMatchObject({ toldAt: null, decidedAt: null });
  });

  it('three refused emails count as a wrong setting: retried, not handed over; one good answer starts the count again', async () => {
    const w = await world();
    failStatus = 400;
    const leads = [w, await w.addLead(), await w.addLead()] as any[];
    const rows = [w.row, leads[1].row, leads[2].row];
    await w.receive('FAILS alpha');
    await w.receive('FAILS beta', leads[1].lead.email);
    await w.receive('FAILS gamma', leads[2].lead.email);
    for (const row of rows) await processEnrollment(row.id, DUE);
    const statuses = async () => (await Promise.all(rows.map((r) => prisma.aiRepEnrollment.findUnique({ where: { id: r.id } })))).map((r: any) => r.status);
    expect(await statuses()).toEqual(['WAITING_HUMAN', 'WAITING_HUMAN', 'ACTIVE']);
    expect(outbox).toEqual([]);
  });
});
