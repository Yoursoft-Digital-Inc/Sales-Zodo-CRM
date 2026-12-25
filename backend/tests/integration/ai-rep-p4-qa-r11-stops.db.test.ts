/**
 * QA 2 (round 11): ways around the check for a request to stop, and leads held when they should not be. Real database,
 * engine, classifier and services; only the model, the mail transport and the guard's verdict are stubbed (the stand-in
 * model answers "unsubscribe" for a message containing STOPNOW). Harness as in ai-rep-p4-stops.db.test.ts.
 * Tests named P4-R11-BUG-* are findings and fail until fixed.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

let modelDown = false;
let slow: Promise<void> | null = null;
let duringWrite: null | (() => Promise<unknown>) = null;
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
            // What a provider does for a message its content policy refuses: a 400, every time.
            if (reply.includes('POISON')) throw Object.assign(new Error('400 content_policy_violation'), { status: 400 });
            const category = reply.includes('STOPNOW') ? 'unsubscribe' : reply.includes('AWAY') ? 'out_of_office' : 'question';
            out = { category, summary: 'wrote', answer: category === 'question' ? { subject: 'Re: Hello', body: 'It is 10 dollars.' } : null, confident: true };
          } else if (name === 'ai_rep_message_reply') out = { category: 'question', summary: 'asked', answer: 'It is 10 dollars.', confident: true, stopAll: false };
          else if (name === 'email_draft') { if (duringWrite) await duringWrite(); out = { subject: 'Following up', body: 'Just checking in.' }; }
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

d('QA R11: the check for a request to stop', () => {
  jest.setTimeout(120_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
  const { sendNotice } = require('../../src/modules/ai-rep/booking/notices');
  const { applyCallResult } = require('../../src/modules/ai-rep/ai-rep.call-results');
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
  beforeEach(() => { outbox.length = 0; texts.length = 0; reads.length = 0; modelDown = false; slow = null; duringWrite = null; });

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


  const nothingSent = async (w: World) => {
    expect(outbox).toEqual([]);
    expect(await w.blocked()).toContain(w.lead.email);
  };
  const passes = async (w: World, n: number, from: Date = DUE) => {
    for (let i = 0; i < n; i++) await w.run(after(i * 200, from));
  };

  // ── Ways to get a contact past the check ─────────────────────────────────────
  it('OK: stop behind 30 newer mails of the lead, run ended and lead added again: found, ten reads a pass, nothing sent', async () => {
    const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', endedAt: NOW, nextActionAt: null });
    await w.receive('STOPNOW');
    for (let i = 0; i < 30; i++) await w.receive(`note ${i}`);
    await w.again();
    await passes(w, 6);
    await nothingSent(w);
  });

  it('OK: two records with one address: the second is stopped by the verdict of the first without another read', async () => {
    const w = await world();
    const twin = await w.addLead();
    await prisma.lead.update({ where: { id: twin.lead.id }, data: { email: w.lead.email } });
    await w.receive('STOPNOW');
    await w.run();
    const before = reads.length;
    await processEnrollment(twin.row.id, DUE);
    expect(outbox).toEqual([]);
    expect(reads.length).toBe(before);
    expect(await prisma.aiRepEnrollment.findUnique({ where: { id: twin.row.id } })).toMatchObject({ outcome: 'OPTED_OUT' });
  });

  it('P4-R11-BUG-1: a "stop" below more than 3000 characters of text is read as clear, for good', async () => {
    const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', endedAt: NOW, nextActionAt: null });
    await w.receive(`${'> earlier mail quoted above the answer\n'.repeat(90)}\nSTOPNOW please`);
    await w.again();
    await passes(w, 2);
    await nothingSent(w);
  });

  it('P4-R11-BUG-2: a colleague who is also a lead the AI is working says "stop" in the thread: the first lead is emailed again', async () => {
    const w = await world();
    const colleague = await w.addLead();
    await w.receive('STOPNOW', colleague.lead.email);
    await passes(w, 2);
    await nothingSent(w);
  });

  it.each([['off', false], ['on', true]])('P4-R11-BUG-3: the lead\'s address is corrected after their "stop" from the old one (thread matching %s)', async (_n, threadMatchEnabled) => {
    const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', endedAt: NOW, nextActionAt: null }, { threadMatchEnabled });
    await w.receive('STOPNOW');
    await prisma.lead.update({ where: { id: w.lead.id }, data: { email: `new-${w.lead.email}` } });
    await w.again();
    await passes(w, 2);
    expect(outbox).toEqual([]);
  });

  it('OK: a "stop" that arrives while the next email is being written is caught before sending', async () => {
    const w = await world();
    duringWrite = () => w.receive('STOPNOW');
    await w.run();
    expect(reads).toHaveLength(1); // it arrived during the writing, and was read right before sending
    expect(outbox).toEqual([]);
  });

  it('P4-R11-BUG-4: an unread "stop" that someone moves out of the inbox by deleting it no longer counts', async () => {
    const w = await world();
    const mail = await w.receive('STOPNOW');
    await prisma.email.update({ where: { id: mail.id }, data: { deletedAt: new Date(), folder: 'TRASH' } });
    await w.run();
    expect(outbox).toEqual([]);
  });

  // ── Held when they should not be ─────────────────────────────────────────────
  it('P4-R11-BUG-5: a reply the model provider rejects every time is never handed to a person', async () => {
    const w = await world();
    await w.receive('POISON but please call me, I want to buy');
    await passes(w, 8);
    const handed = await prisma.aiRepEvent.count({ where: { tenantId: w.o.tenantId, type: 'REPLY_RECEIVED' } });
    expect({ handed, status: (await w.current()).status }).toEqual({ handed: 1, status: 'WAITING_HUMAN' });
  });

  it('OK: a normal run with no received mail asks the classifier nothing', async () => {
    const w = await world();
    await w.run();
    expect(outbox).toEqual([w.lead.email]);
    expect(reads).toHaveLength(0);
  });

  it('OK: one reply costs one read, and the later contact none', async () => {
    const w = await world();
    await w.receive('how much is it?');
    await w.run();
    await w.run(after(60 * 24 * 12));
    expect(reads).toHaveLength(1);
    expect(outbox).toHaveLength(2);
  });

  it('COUNT: what mail that no release ever classified costs at the first contact after release', async () => {
    const w = await world();
    for (let i = 0; i < 25; i++) await w.receive(`old note ${i}`);
    await w.handledUpTo(after(0, NOW));
    const contacts: number[] = [];
    for (let i = 0; i < 3; i++) {
      await w.run(after(i * 2));
      contacts.push(reads.length);
    }
    expect(contacts).toEqual([10, 20, 25]);
    expect(outbox).toHaveLength(1);
    expect((await w.notices()).length).toBe(0);
  });

  it('OK: an outage holds, one notice for each owner for all leads, and contact resumes by itself afterwards', async () => {
    const w = await world();
    const two = await w.addLead();
    await w.handledUpTo(after(0, NOW));
    await prisma.aiRepEnrollment.update({ where: { id: two.row.id }, data: { lastInboundAt: NOW } });
    await w.receive('see you');
    await w.receive('thanks', two.lead.email);
    modelDown = true;
    for (let i = 0; i < 10; i++) {
      await w.run(after(i * 200));
      await processEnrollment(two.row.id, after(i * 200));
    }
    expect(outbox).toEqual([]);
    expect(await w.notices()).toHaveLength(1);
    expect(reads.length).toBeLessThanOrEqual(20);
    modelDown = false;
    await w.run(after(3000));
    await processEnrollment(two.row.id, after(3000));
    expect(outbox.sort()).toEqual([w.lead.email, two.lead.email].sort());
  });
});
