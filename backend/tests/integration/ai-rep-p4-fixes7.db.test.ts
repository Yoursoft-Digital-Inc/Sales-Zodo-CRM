/**
 * AI Sales Rep Phase 4, fixes after QA round 7 (reply matching by thread): emails still unread when a run ends, a text
 * message that must not move the email cursor, answers to meeting emails, and what the email writer is told a third
 * person's message is. Real engine; only the model, the mail transport and the guard's verdict are stubbed. Runs only
 * when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

const asked: Array<{ name: string; user: string }> = [];
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  countTokens: jest.fn(async () => undefined),
  openai: () => ({
    chat: {
      completions: {
        create: jest.fn(async (args: any) => {
          const name = String(args.response_format?.json_schema?.name);
          const user = String(args.messages[args.messages.length - 1].content);
          asked.push({ name, user });
          let out: Record<string, unknown> = {};
          if (name === 'ai_rep_reply') {
            const reply = user.split('<reply>')[1].split('</reply>')[0];
            const category = reply.includes('STOPNOW') ? 'unsubscribe' : reply.includes('AWAY') ? 'out_of_office' : 'interested';
            out = { category, summary: 'wrote back', answer: null, confident: true };
          } else if (name === 'ai_rep_message_reply') {
            out = { category: user.includes('NOTKEEN') ? 'not_interested' : 'interested', summary: 'texted', answer: '', confident: true, stopAll: false };
          } else if (name === 'email_draft') out = { subject: 'Following up', body: 'Just checking in.' };
          return { usage: null, choices: [{ message: { content: JSON.stringify(out) } }] };
        }),
      },
    },
  }),
}));
jest.mock('../../src/modules/emails/emails.service', () => ({
  emailsService: {
    sendEmail: jest.fn(async (tenantId: string, userId: string, data: any) => {
      const { prisma } = require('../../src/config/database');
      const messageId = `<sent-${require('crypto').randomUUID()}@zodo-qa.test>`;
      const row = await prisma.email.create({
        data: { tenantId, mailboxOwnerUserId: userId, messageId, fromAddress: 'rep@zodo-qa-sender.test', toAddresses: data.toAddresses, subject: data.subject, bodyText: data.bodyText, status: 'SENT', folder: 'SENT', leadId: data.leadId ?? null },
      });
      return { id: row.id };
    }),
  },
}));
/** Verdicts for the next guard checks, in order; "go" when there are none. */
const verdicts: Array<{ ok: boolean; retryAt?: Date }> = [];
jest.mock('../../src/modules/ai-rep/ai-rep.step-brain', () => ({ decideStep: jest.fn(async () => null) }));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => verdicts.shift() ?? { ok: true }),
  ownerMailboxReady: jest.fn(async () => true),
}));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep P4 fixes after QA round 7', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { findNewReplies } = require('../../src/modules/ai-rep/ai-rep.replies');
  const { bookMeeting, rescheduleMeeting, cancelMeeting } = require('../../src/modules/ai-rep/booking/booking.service');
  const { sendNotice } = require('../../src/modules/ai-rep/booking/notices');
  const { writeEmailService } = require('../../src/modules/sales-ai/write-email.service');
  const { saveIntroTest, introTestReport } = require('../../src/modules/ai-rep/ai-rep.intro-test');
  const { emailsService } = require('../../src/modules/emails/emails.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');
  const STARTED = new Date('2026-12-02T00:00:00Z');

  afterAll(async () => {
    for (const o of owners) {
      await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.mailAccount.deleteMany({ where: { tenantId: o.tenantId } });
    }
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => { asked.length = 0; verdicts.length = 0; });

  async function world(settings: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: {
        tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6], threadMatchEnabled: true,
        knowledge: { pitch: 'We build CRMs', callToAction: 'a call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] }, ...settings,
      },
    });
    const account = await prisma.mailAccount.create({ data: { tenantId: o.tenantId, ownerUserId: o.userId, address: `sales-${randomUUID().slice(0, 6)}@ourco.test` } });
    const tag = randomUUID().slice(0, 8);
    const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'Lena', lastName: 'Lead', email: `lena-${tag}@acme-qa.com`, phone: '+14165550100', timezone: 'America/Toronto' } });
    const enrollment = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, ownerEmployeeId: o.employeeId, status: 'ACTIVE', step: 1, planStep: 1, startedAt: STARTED, nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-20T00:00:00Z') },
    });
    const messageId = `<ai-${tag}@zodo-qa.test>`;
    const sent = await prisma.email.create({
      data: { tenantId: o.tenantId, messageId, fromAddress: account.address, toAddresses: [{ email: lead.email, name: '' }], subject: 'Hello', bodyText: 'Body', status: 'SENT', folder: 'SENT', leadId: lead.id, mailboxOwnerUserId: o.userId },
    });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: enrollment.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', emailId: sent.id, createdAt: new Date('2026-12-03T14:00:00Z') } });
    const colleague = `boss-${tag}@acme-qa.com`;
    const receive = (from: string, bodyText: string, at: string, extra: Record<string, unknown> = {}) =>
      prisma.email.create({
        data: { tenantId: o.tenantId, mailboxOwnerUserId: o.userId, fromAddress: from, threadId: messageId, toAddresses: [{ email: account.address, name: '' }], subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date(at), ...extra },
      });
    const text = (body: string) =>
      prisma.aiRepMessage.create({ data: { tenantId: o.tenantId, leadId: lead.id, enrollmentId: enrollment.id, channel: 'SMS', direction: 'INBOUND', sentBy: 'LEAD', body, fromNumber: '+14165550100', toNumber: '+14165550999', status: 'RECEIVED', createdAt: new Date('2026-12-05T12:00:00Z') } });
    const row = () => prisma.aiRepEnrollment.findUnique({ where: { id: enrollment.id } });
    const dne = async () => (await prisma.emailSuppression.findMany({ where: { tenantId: o.tenantId } })).map((s: any) => s.email).sort();
    const run = () => processEnrollment(enrollment.id, NOW);
    return { o, account, lead, enrollment, colleague, receive, text, row, dne, run };
  }

  it('a stop held behind the lead\'s reply is not hidden by a later message, and the outcome stays', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'STOPNOW', '2026-12-05T10:00:00Z');
    const stop = await w.receive(w.colleague, 'STOPNOW', '2026-12-05T10:01:00Z');
    await w.receive(w.colleague, 'AWAY', '2026-12-05T10:02:00Z');
    expect((await w.run()).detail).toBe('unsubscribe');
    expect(await w.dne()).toEqual([w.colleague, w.lead.email].sort());
    expect(await w.row()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    expect((await prisma.email.findUnique({ where: { id: stop.id } })).leadId).toBe(w.lead.id);
    const events = await prisma.aiRepEvent.findMany({ where: { tenantId: w.o.tenantId, type: 'REPLY_RECEIVED' }, orderBy: { createdAt: 'asc' } });
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ emailId: stop.id, metadata: expect.objectContaining({ category: 'unsubscribe', afterEnd: true, linkedByThread: 2 }) });
  });

  it('a text message does not move the email cursor: an older unread "stop" is read at the next check', async () => {
    const w = await world({ smsEnabled: true });
    await w.receive(w.lead.email, 'STOPNOW', '2026-12-05T11:00:00Z');
    await w.text('tell me more');
    expect((await w.run()).outcome).toBe('reply');
    expect((await w.row()).lastInboundAt).toBeNull();
    expect((await w.run()).detail).toBe('unsubscribe');
    expect(await w.dne()).toEqual([w.lead.email]);
  });

  it('a text message that ends the run: the unread emails are still read, and a "stop" is kept', async () => {
    const w = await world({ smsEnabled: true });
    await w.receive(w.colleague, 'STOPNOW', '2026-12-05T11:00:00Z');
    await w.text('NOTKEEN');
    expect((await w.run()).detail).toBe('not_interested');
    expect(await w.dne()).toEqual([w.colleague, w.lead.email].sort());
    expect(await w.row()).toMatchObject({ status: 'STOPPED', outcome: 'NOT_INTERESTED' });
  });

  it('an answer to the confirmation, the new time, a reminder or the cancellation is matched by thread', async () => {
    const w = await world({ bookingEnabled: true });
    await prisma.aiRepAvailability.create({ data: { tenantId: w.o.tenantId, userId: w.o.userId, enabled: true, timezone: 'America/Toronto', bookingToken: randomUUID() } });
    const booked = await bookMeeting({
      tenantId: w.o.tenantId, ownerUserId: w.o.userId, startsAt: new Date('2026-12-14T16:00:00Z'), leadId: w.lead.id, source: 'LINK', channel: 'EMAIL',
      guest: { name: 'Lena Lead', email: w.lead.email, phone: null, timezone: 'America/Toronto' }, now: NOW,
    });
    expect(booked.status).toBe('booked');
    await sendNotice(booked.meeting, 'CONFIRMATION', NOW);
    const moved = await rescheduleMeeting({ tenantId: w.o.tenantId, meetingId: booked.meeting.id, startsAt: new Date('2026-12-15T16:00:00Z'), by: 'GUEST', now: NOW });
    await sendNotice(moved.meeting, 'MOVED', NOW);
    await sendNotice(moved.meeting, 'REMINDER_24', NOW);
    const cancelled = await cancelMeeting({ tenantId: w.o.tenantId, meetingId: booked.meeting.id, by: 'GUEST', now: NOW });
    await sendNotice(cancelled.meeting, 'CANCELLED', NOW);

    const notices = await prisma.email.findMany({ where: { tenantId: w.o.tenantId, fromAddress: 'rep@zodo-qa-sender.test' } });
    expect(notices).toHaveLength(4);
    for (const [i, notice] of notices.entries()) {
      await w.receive(`c${i}-${w.colleague}`, 'who is this?', '2026-12-09T16:00:00Z', { threadId: notice.messageId });
    }
    const found = await findNewReplies(await w.row(), w.lead, { byThread: true });
    expect(found).toHaveLength(4);
  });

  it('the email writer is told a third person\'s message is theirs; the lead\'s, the rep\'s and the rep\'s own copy read as before', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'FROM-LEAD', '2026-12-05T10:00:00Z', { leadId: w.lead.id });
    await w.receive(w.colleague, 'FROM-COLLEAGUE', '2026-12-05T10:01:00Z', { leadId: w.lead.id });
    await w.receive(w.account.address, 'OWN-COPY', '2026-12-05T10:02:00Z', { leadId: w.lead.id });
    await writeEmailService.write(w.o.tenantId, w.o.userId, undefined, { instruction: 'follow up', to: w.lead.email, leadId: w.lead.id, skipComposeLimit: true });
    const prompt = asked.find((a) => a.name === 'email_draft')!.user;
    const who = (body: string) => new RegExp(`([^\\n]*) on [^\\n]*\\nSubject: [^\\n]*\\n${body}`).exec(prompt)?.[1];
    expect(who('Body')).toBe('Sent by the rep');
    expect(who('FROM-LEAD')).toBe('Received from them');
    expect(who('FROM-COLLEAGUE')).toBe('Received from someone else, not this person,');
    expect(who('OWN-COPY')).toBe('Sent by the rep');
  });

  it.each([
    ['the send fails', () => emailsService.sendEmail.mockRejectedValueOnce(new Error('QA: mailbox down')), 'error'],
    ['the guard says "not now" after the email was written', () => verdicts.push({ ok: true }, { ok: false, retryAt: NOW }), 'retry_later'],
  ])('the first email keeps its version when %s, and is not a send until it goes', async (_name, breakIt, outcome) => {
    const w = await world();
    await saveIntroTest(w.o.tenantId, w.o.userId, { enabled: true, a: 'OPENING-A', b: 'OPENING-B' });
    await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { step: 0, planStep: 0, product: 'Zodo CRM', nextActionAt: NOW } });
    const sends = async () => (await introTestReport(w.o.tenantId)).variants.reduce((n: number, v: any) => n + v.sends, 0);
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.1); // a tie gives A
    breakIt();
    expect((await w.run()).outcome).toBe(outcome);
    expect(await w.row()).toMatchObject({ introVariant: 'A', step: 0 });
    expect(await sends()).toBe(0);
    random.mockReturnValue(0.9); // a tie would now give B
    await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { nextActionAt: NOW } });
    expect((await w.run()).outcome).toBe('sent');
    expect((await w.row()).introVariant).toBe('A');
    expect(await sends()).toBe(1);
    random.mockRestore();
  });
});
