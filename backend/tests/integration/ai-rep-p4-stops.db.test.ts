/**
 * A request to stop that nobody acted on is noticed before the AI next contacts the lead.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';
import { stripOurQuotes } from '../../src/modules/ai-rep/ai-rep.quotes';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

let modelDown = false;
let slow: Promise<void> | null = null;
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
            if (reply.includes('BROKEN')) throw Object.assign(new Error('broken'), { status: 500 });
            if (reply.includes('REFUSED')) throw Object.assign(new Error('refused'), { status: 400 });
            if (slow) await slow;
            if (modelDown) throw new Error('model down');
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

d('AI Rep P4: a request to stop is noticed before the next contact', () => {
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
  beforeEach(() => { outbox.length = 0; texts.length = 0; reads.length = 0; modelDown = false; slow = null; });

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

  const stoppedWithNothingSent = async (w: World) => {
    expect(await w.current()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    expect(await w.blocked()).toContain(w.lead.email);
    expect(outbox).toEqual([]);
  };
  const callResult = async (w: World) => {
    const call = await prisma.aiRepCall.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.row.id, leadId: w.lead.id, idempotencyKey: randomUUID(), platformCallId: `p-${randomUUID()}`, toNumber: '+14165550100', startedAt: NOW } });
    return applyCallResult(w.o.tenantId, call.id, { type: 'call.summarized', callId: call.platformCallId, status: 'COMPLETED', salesOutcome: 'NOT_INTERESTED', summary: 'no' }, NOW);
  };
  const heldNotices = async (w: World) => (await w.notices()).filter((n: any) => n.title.includes('holding contact'));

  it("the lead's own stop behind their newer message ends the run and nothing is answered", async () => {
    const w = await world();
    await w.receive('STOPNOW');
    await w.receive('what does it cost?');
    await w.run();
    await stoppedWithNothingSent(w);
  });

  it("held back: a colleague's stop behind the lead's question is noticed before the answer goes out", async () => {
    const w = await world({}, { threadMatchEnabled: true });
    await w.receive('what does it cost?');
    await w.receive('STOPNOW', 'boss@acme-qa.com');
    await w.run(NOW);
    await stoppedWithNothingSent(w);
    expect(await w.blocked()).toContain('boss@acme-qa.com');
  });

  it('thread matching off: mail from others is not read, as before', async () => {
    const w = await world();
    await w.receive('STOPNOW', 'boss@acme-qa.com');
    await w.run();
    expect(outbox).toEqual([w.lead.email]);
    expect(await w.blocked()).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('a stop that arrives after the run ended is noticed when the lead is added again', async () => {
    const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', nextActionAt: null });
    await w.receive('STOPNOW');
    await w.again();
    await w.run();
    await stoppedWithNothingSent(w);
    expect((await w.notices()).map((n: any) => n.title)).toContain('A lead asked to stop');
  });

  it('a person stopped the run with the stop unread: the same', async () => {
    const w = await world();
    await w.receive('STOPNOW');
    await aiRepService.stop(w.o.tenantId, w.row.id, w.actor);
    await w.again();
    await w.run();
    await stoppedWithNothingSent(w);
  });

  it('more unread than one pass reads: the lead is held until all are read, ten a pass', async () => {
    const w = await world();
    await w.receive('STOPNOW');
    for (let i = 0; i < 22; i++) await w.receive(`AWAY ${i}`);
    await w.handledUpTo(after(-1));
    expect((await w.run()).outcome).toBe('retry_later');
    expect(reads).toHaveLength(10);
    expect((await w.run(after(2))).outcome).toBe('retry_later');
    await w.run(after(4));
    expect(reads).toHaveLength(23);
    await stoppedWithNothingSent(w);
  });

  it('a model outage holds, retries with a growing pause, tells the owner once for all leads, and hands nobody over', async () => {
    const w = await world();
    const second = await w.addLead();
    await w.receive('what does it cost?');
    await w.receive('how fast is it?', second.lead.email);
    modelDown = true;
    expect((await w.run()).outcome).toBe('retry_later');
    expect((await processEnrollment(second.row.id, DUE)).outcome).toBe('retry_later');
    expect(reads).toHaveLength(2);
    await w.run(after(1));
    expect(reads).toHaveLength(2);
    await w.run(after(6));
    expect(reads).toHaveLength(3);
    await w.run(after(12));
    expect(reads).toHaveLength(3); // the second pause is 15 minutes
    expect((await w.current()).status).toBe('ACTIVE');
    expect(await heldNotices(w)).toHaveLength(1);
    const held = await prisma.aiRepEvent.findMany({ where: { tenantId: w.o.tenantId, leadId: w.lead.id, type: 'SKIPPED' } });
    expect(held.map((e: any) => e.summary)).toEqual([expect.stringContaining('Contact is held')]);
    expect(outbox).toEqual([]);
    modelDown = false;
    expect((await w.run(after(30))).detail).toBe('auto_replied');
    expect(outbox).toEqual([w.lead.email]);
  });

  it('a read that fails after the run ended is not "no stop": the next run reads it first', async () => {
    const w = await world({}, { callsEnabled: true });
    await w.receive('STOPNOW');
    modelDown = true;
    await callResult(w);
    await w.run();
    expect(await w.blocked()).toEqual([]);
    modelDown = false;
    await w.again();
    await w.handledUpTo(after(-1));
    await w.run(after(10));
    await stoppedWithNothingSent(w);
  });

  it('the call webhook does not wait for the model', async () => {
    const w = await world();
    await w.receive('STOPNOW');
    let release: () => void = () => undefined;
    slow = new Promise<void>((resolve) => { release = resolve; });
    expect((await callResult(w)).acted).toBe(true);
    expect(await w.blocked()).toEqual([]);
    release();
    await w.run();
    expect(await w.blocked()).toEqual([w.lead.email]);
  });

  it('reminders: held on doubt, stopped on a stop; confirmations and cancellations are not read for', async () => {
    const w = await world({ status: 'COMPLETED', outcome: 'MEETING_BOOKED', nextActionAt: null });
    const meeting = await w.meeting();
    await w.receive('STOPNOW');
    modelDown = true;
    expect((await sendNotice(meeting, 'REMINDER_24', DUE)).status).toBe('not_now');
    modelDown = false;
    expect((await sendNotice(meeting, 'REMINDER_24', after(10))).status).toBe('blocked');
    expect(outbox).toEqual([]);
    // The block is the do-not-email list, which the other notices respected before this change too.
    await prisma.emailSuppression.deleteMany({ where: { tenantId: w.o.tenantId } });
    const calls = reads.length;
    modelDown = true;
    await w.receive('something new');
    expect((await sendNotice(meeting, 'CONFIRMATION', after(11))).status).toBe('sent');
    expect((await sendNotice(meeting, 'CANCELLED', after(12))).status).toBe('sent');
    expect(reads).toHaveLength(calls);
  });

  it('approve first: an approval is refused and nothing is sent', async () => {
    const w = await world({ status: 'PENDING_APPROVAL', step: 0, planStep: 0, pendingDraft: { subject: 'Hi', bodyText: 'Hello', kind: 'STEP' } });
    await w.receive('STOPNOW');
    await expect(aiRepService.approve(w.o.tenantId, w.row.id, undefined, w.actor)).rejects.toThrow(/Cannot send/);
    await stoppedWithNothingSent(w);
  });

  it('a text is not answered while an email from the lead asks to stop', async () => {
    const w = await world({}, { smsEnabled: true });
    await w.receive('STOPNOW');
    await prisma.aiRepMessage.create({ data: { tenantId: w.o.tenantId, leadId: w.lead.id, enrollmentId: w.row.id, channel: 'SMS', direction: 'INBOUND', sentBy: 'LEAD', body: 'price?', fromNumber: '+14165550100', toNumber: '+14165550999', status: 'RECEIVED', createdAt: new Date('2026-12-05T12:00:00Z') } });
    await w.run(NOW);
    expect(texts).toEqual([]);
    await stoppedWithNothingSent(w);
  });

  it('an email already classified is not paid for twice, also one handled before this release', async () => {
    const w = await world();
    const old = await w.receive('what does it cost?');
    await prisma.aiRepEvent.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.row.id, leadId: w.lead.id, type: 'REPLY_RECEIVED', summary: 'x', emailId: old.id, metadata: { category: 'question', confident: true } } });
    await w.handledUpTo(old.receivedAt);
    await w.run();
    expect(reads).toEqual([]);
    expect(outbox).toEqual([w.lead.email]);
    await w.receive('how fast is it?');
    await w.run(after(1));
    expect(reads).toHaveLength(1);
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { nextActionAt: after(2) } });
    await w.run(after(3));
    expect(reads).toHaveLength(1);
  });

  it('old mail: read when nobody has, but not from long before the AI first worked on the lead', async () => {
    const w = await world();
    await w.receive('STOPNOW', w.lead.email, { receivedAt: new Date('2026-08-01T00:00:00Z') });
    await w.handledUpTo(new Date('2026-12-04T00:00:00Z'));
    await w.run();
    expect(outbox).toEqual([w.lead.email]);
    expect(reads).toEqual([]);
    await w.receive('STOPNOW', w.lead.email, { receivedAt: new Date('2026-11-01T00:00:00Z') });
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { nextActionAt: after(1) } });
    outbox.length = 0;
    await w.run(after(2));
    await stoppedWithNothingSent(w);
  });

  it('two workers at once: nothing is sent, one verdict is kept and the owner is told once', async () => {
    const down = await world();
    const second = await down.addLead();
    await down.receive('one');
    await down.receive('two', second.lead.email);
    await prisma.aiRepEnrollment.updateMany({ where: { tenantId: down.o.tenantId }, data: { lastInboundAt: new Date('2026-12-06T00:00:00Z') } });
    modelDown = true;
    await Promise.all([down.run(), processEnrollment(second.row.id, DUE)]);
    expect(await heldNotices(down)).toHaveLength(1);
    modelDown = false;
    const w = await world();
    await w.receive('STOPNOW');
    await w.handledUpTo(new Date('2026-12-06T00:00:00Z'));
    await Promise.all([w.run(), w.run()]);
    await stoppedWithNothingSent(w);
    expect(await prisma.aiRepMailCheck.count({ where: { tenantId: w.o.tenantId } })).toBe(1);
  });

  it('a business with the AI Sales Rep off: nothing is read and nothing changes', async () => {
    const w = await world({}, { enabled: false });
    await w.receive('STOPNOW');
    expect((await w.run()).outcome).toBe('disabled');
    expect((await sendNotice(await w.meeting(), 'REMINDER_24', DUE)).status).toBe('sent');
    expect(reads).toEqual([]);
    expect(await w.blocked()).toEqual([]);
  });

  const pauseAndResume = async (w: World) => {
    await aiRepService.pause(w.o.tenantId, w.row.id, w.actor);
    await aiRepService.resume(w.o.tenantId, w.row.id, w.actor);
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { nextActionAt: DUE } });
  };
  const check = (w: World) => prisma.aiRepMailCheck.findFirst({ where: { tenantId: w.o.tenantId } });

  it('an email that can never be read holds until a person, having been told, resumes; who decided is recorded', async () => {
    const w = await world();
    await w.receive('one');
    modelDown = true;
    expect((await w.run()).outcome).toBe('retry_later');
    expect((await check(w)).toldAt).not.toBeNull();
    await pauseAndResume(w);
    expect(await check(w)).toMatchObject({ decidedByUserId: w.o.userId, verdict: 'UNREADABLE' });
    const events = await prisma.aiRepEvent.findMany({ where: { tenantId: w.o.tenantId, type: 'SKIPPED' } });
    expect(events.map((e: any) => e.metadata.decidedByUserId).filter(Boolean)).toEqual([w.o.userId]);
    expect((await w.run(after(1))).detail).toBe('passed_unread');
    await w.run(after(2));
    expect(outbox).toEqual([w.lead.email]);
  });

  it("the decision is for that email only, and a stop read in it later still counts", async () => {
    const w = await world();
    await w.receive('STOPNOW');
    modelDown = true;
    await w.run();
    await pauseAndResume(w);
    await w.run(after(1));
    modelDown = false;
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { nextActionAt: after(400) } });
    await w.run(after(401));
    await stoppedWithNothingSent(w);
  });

  it('resuming before the owner was told decides nothing; an email read as a stop is never decided away', async () => {
    const w = await world();
    const mail = await w.receive('one');
    await prisma.aiRepMailCheck.create({ data: { tenantId: w.o.tenantId, leadId: w.lead.id, emailId: mail.id, verdict: 'UNREADABLE' } });
    await pauseAndResume(w);
    expect((await check(w)).decidedAt).toBeNull();
    await prisma.aiRepMailCheck.updateMany({ where: { tenantId: w.o.tenantId }, data: { verdict: 'STOP', toldAt: NOW } });
    await prisma.emailSuppression.create({ data: { tenantId: w.o.tenantId, email: w.lead.email, reason: 'UNSUBSCRIBED' } });
    await pauseAndResume(w);
    expect((await check(w)).decidedAt).toBeNull();
    await w.run(after(1));
    expect(outbox).toEqual([]);
  });

  it('the records go with the email, the lead and the business', async () => {
    const w = await world();
    const rows = () => prisma.aiRepMailCheck.count({ where: { tenantId: w.o.tenantId } });
    const add = (emailId: string, leadId: string | null) => prisma.aiRepMailCheck.create({ data: { tenantId: w.o.tenantId, leadId, emailId, verdict: 'CLEAR' } });
    const second = await w.addLead();
    const a = await w.receive('a');
    const b = await w.receive('b', second.lead.email);
    await add(a.id, w.lead.id);
    await add(b.id, second.lead.id);
    await prisma.email.delete({ where: { id: a.id } });
    expect(await rows()).toBe(1);
    await prisma.lead.delete({ where: { id: second.lead.id } });
    expect(await rows()).toBe(0);
    const keys = await prisma.$queryRaw`SELECT conrelid::regclass::text AS "table", confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('"AiRepMailCheck"'::regclass, '"AiRepKnowledgeGap"'::regclass)`;
    expect((keys as any[]).map((k) => k.confdeltype)).toEqual(['c', 'c', 'c', 'c']);
  });

  const sentBody = 'Hi Lena,\n\nWe build CRMs for small teams. Shall we talk?\n\nSam\n\n—\nDon\'t want these emails? Unsubscribe: https://crm.example.invalid/u/abc123';
  const quoted = sentBody.split('\n').map((l) => `> ${l}`).join('\n');
  const outlook = `________________________________\nFrom: Sam <rep@ourco.test>\nSent: Thursday\nSubject: Hello\n\n${sentBody.replace('Unsubscribe: https://crm.example.invalid/u/abc123', 'Unsubscribe <https://crm.example.invalid/u/abc123>')}`;
  it.each([
    ['top-posted, Gmail', `How much is it?\n\nOn Thu, 3 Dec 2026 at 14:00, Sam <rep@ourco.test> wrote:\n${quoted}`, ['How much is it?']],
    ['bottom-posted, Gmail', `On Thu, 3 Dec 2026 Sam wrote:\n${quoted}\n\nHow much is it?`, ['How much is it?']],
    ['inline', '> We build CRMs for small teams. Shall we talk?\nYes, next week.\n> Sam\nAnd the price?\n> Don\'t want these emails? Unsubscribe: https://crm.example.invalid/u/abc123', ['Yes, next week.', 'And the price?']],
    ['Outlook', `How much is it?\n\n${outlook}`, ['How much is it?']],
    ['written under an Outlook quote', `${outlook}\n\nPlease unsubscribe me.`, ['Please unsubscribe me.']],
    ['their own stop above the quote', `Unsubscribe\n\n${quoted}`, ['Unsubscribe']],
  ])('our quoted email and footer are taken out, their words stay: %s', (_n, reply, kept) => {
    const left = stripOurQuotes(reply, [sentBody]);
    for (const words of kept) expect(left).toContain(words);
    expect(left.replace(/please unsubscribe me\.|^unsubscribe$/gim, '')).not.toMatch(/unsubscribe|small teams/i);
  });

  it('a reply quoting our footer is classified without it', async () => {
    const w = await world();
    await prisma.email.updateMany({ where: { tenantId: w.o.tenantId, status: 'SENT' }, data: { bodyText: sentBody } });
    await w.receive(`How much is it?\n\n> Don't want these emails? Unsubscribe: https://crm.example.invalid/u/abc123`);
    await w.run();
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toMatch(/unsubscribe/i);
  });

  it('an email longer than the maximum is never clear: it holds until a person decides', async () => {
    const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', nextActionAt: null });
    await w.receive(`${'x '.repeat(9000)}STOPNOW ${'y '.repeat(12000)}`);
    await w.again();
    await w.run();
    expect(outbox).toEqual([]);
    expect(await check(w)).toMatchObject({ verdict: 'TOO_LONG' });
    expect((await check(w)).toldAt).not.toBeNull();
  });

  it('old mail of one business is read at most thirty times a minute', async () => {
    const w = await world();
    const more = [await w.addLead(), await w.addLead(), await w.addLead()];
    for (const who of [w, ...more]) {
      for (let i = 0; i < 12; i++) await w.receive(`old note ${i}`, who.lead.email);
      await prisma.aiRepEnrollment.update({ where: { id: who.row.id }, data: { lastInboundAt: NOW } });
    }
    for (const who of [w, ...more]) await processEnrollment(who.row.id, DUE);
    expect(reads).toHaveLength(30);
    for (const who of [w, ...more]) await processEnrollment(who.row.id, after(20));
    expect(reads.length).toBeGreaterThan(30);
  });

  it('in an outage the owner is told once about a reply that has waited over an hour', async () => {
    const w = await world();
    await w.receive('I want to buy', w.lead.email, { receivedAt: new Date(DUE.getTime() - 2 * 60 * 60_000) });
    modelDown = true;
    for (let i = 0; i < 4; i++) await w.run(after(i * 200));
    const waiting = await prisma.notification.findMany({ where: { tenantId: w.o.tenantId, title: 'A reply has been waiting over an hour' } });
    expect(waiting).toHaveLength(1);
  });

  it('three different emails refused in a row are a wrong setting: the third is held and retried, not handed over', async () => {
    const w = await world();
    const more = [await w.addLead(), await w.addLead()];
    const statuses: string[] = [];
    for (const [i, who] of [w, ...more].entries()) {
      await w.receive(`REFUSED number ${i}`, who.lead.email);
      await processEnrollment(who.row.id, DUE);
      statuses.push((await prisma.aiRepEnrollment.findUnique({ where: { id: who.row.id } })).status);
    }
    expect(statuses).toEqual(['WAITING_HUMAN', 'WAITING_HUMAN', 'ACTIVE']);
    expect(outbox).toEqual([]);
  });

  /** Unreadable emails a person has decided about, already handled, newest last. */
  const decidedMails = async (w: World, texts: string[]) => {
    for (const [i, text] of texts.entries()) {
      const mail = await w.receive(text, w.lead.email, { receivedAt: after(i) });
      if (text.includes('BROKEN')) await prisma.aiRepMailCheck.create({ data: { tenantId: w.o.tenantId, leadId: w.lead.id, emailId: mail.id, verdict: 'UNREADABLE', attempts: 3, toldAt: NOW, decidedAt: NOW, decidedByUserId: w.o.userId } });
    }
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { lastInboundAt: after(60) } });
  };

  it('failing emails a person decided about never hide an older stop', async () => {
    const w = await world();
    await decidedMails(w, ['STOPNOW', 'BROKEN one', 'BROKEN two', 'BROKEN three']);
    await w.run(after(100));
    await stoppedWithNothingSent(w);
  });

  it('an email that always fails does not keep an older one from being read, and then does not hold a decided lead', async () => {
    const w = await world();
    await decidedMails(w, ['send me the details', 'BROKEN one']);
    await w.run(after(100));
    expect(reads.some((t) => t.includes('send me the details'))).toBe(true);
    expect(outbox).toEqual([w.lead.email]);
  });

  it('while undecided, a failing email holds the lead but the older one is read on the next pass; after a resume the lead is contacted', async () => {
    const w = await world();
    const older = await w.receive('send me the details', w.lead.email, { receivedAt: after(0) });
    await w.receive('BROKEN always', w.lead.email, { receivedAt: after(1) });
    await w.handledUpTo(after(60));
    await w.run(after(100));
    await w.run(after(300));
    expect(await prisma.aiRepMailCheck.findFirst({ where: { tenantId: w.o.tenantId, emailId: older.id } })).toMatchObject({ verdict: 'CLEAR' });
    expect(outbox).toEqual([]);
    await aiRepService.pause(w.o.tenantId, w.row.id, w.actor);
    await aiRepService.resume(w.o.tenantId, w.row.id, w.actor);
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { nextActionAt: DUE } });
    await w.run(after(600));
    expect(outbox).toEqual([w.lead.email]);
  });

  it('a reply that came with a decided, unreadable newest one is still handled', async () => {
    const w = await world();
    await w.receive('how much is it?', w.lead.email, { receivedAt: after(-3) });
    const broken = await w.receive('BROKEN', w.lead.email, { receivedAt: after(-2) });
    await prisma.aiRepMailCheck.create({ data: { tenantId: w.o.tenantId, leadId: w.lead.id, emailId: broken.id, verdict: 'UNREADABLE', attempts: 3, toldAt: NOW, decidedAt: NOW, decidedByUserId: w.o.userId } });
    await w.run();
    expect(await prisma.aiRepEvent.count({ where: { tenantId: w.o.tenantId, type: 'REPLY_RECEIVED' } })).toBe(1);
    expect(outbox).toEqual([w.lead.email]);
  });

  it('in an outage one email of a lead is tried a pass, and an undecided lead stays held', async () => {
    const w = await world();
    for (let i = 0; i < 6; i++) await w.receive(`note ${i}`);
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { lastInboundAt: NOW } });
    modelDown = true;
    await w.run();
    expect(reads).toHaveLength(1);
    await w.run(after(10));
    expect(reads).toHaveLength(2);
    expect(outbox).toEqual([]);
  });

  describe('unsubscribing with the link', () => {
    const app = () => {
      const express = require('express');
      const { unsubscribePublicRoutes } = require('../../src/modules/ai-agent/unsubscribe.public-routes');
      return express().use(unsubscribePublicRoutes);
    };
    const press = async (w: World) => {
      const { unsubscribeToken } = require('../../src/modules/ai-agent/outreach.service');
      const server = app().listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      const res = await fetch(`http://127.0.0.1:${server.address().port}/unsubscribe/${unsubscribeToken(w.o.tenantId, w.lead.email)}`, { method: 'POST' });
      await new Promise((r) => server.close(r));
      expect(res.status).toBe(200);
    };
    const optOuts = async (w: World) => {
      const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
      const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      const report = await getResults(w.o.tenantId, { from: day(-60), to: day(1) });
      return report.optOuts.find((o: any) => o.channel === 'EMAIL').optedOut;
    };
    const noted = (w: World) => prisma.aiRepEvent.count({ where: { tenantId: w.o.tenantId, type: 'OPT_OUT' } });

    it('is counted once after the run ended, however often the button is pressed', async () => {
      const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', nextActionAt: null });
      await press(w);
      await press(w);
      expect(await noted(w)).toBe(1);
      expect(await optOuts(w)).toBe(1);
      expect(await w.blocked()).toEqual([w.lead.email]);
    });

    it('is still counted once when a run is active and then stops for it', async () => {
      const w = await world();
      await press(w);
      await w.run();
      expect((await w.current()).outcome).toBe('OPTED_OUT');
      expect(await optOuts(w)).toBe(1);
      expect(outbox).toEqual([]);
    });
  });

  it('do not contact stops a lead as before, without the model', async () => {
    const w = await world();
    await prisma.lead.update({ where: { id: w.lead.id }, data: { doNotContact: true } });
    await w.receive('what?');
    await w.run();
    expect(await w.current()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    expect(reads).toEqual([]);
  });
});
