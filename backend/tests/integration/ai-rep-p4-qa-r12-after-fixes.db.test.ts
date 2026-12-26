/**
 * QA 2 (round 12): the round 11 fixes and what came with them. Real database, engine, classifier and services; only the
 * model, the mail transport and the guard's verdict are stubbed (the stand-in model answers "unsubscribe" for a message
 * containing STOPNOW and fails for one containing FAILS). Harness as in ai-rep-p4-stops.db.test.ts.
 * Tests named P4-R12-BUG-* are findings and fail until fixed.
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

d('QA R12: after the round 11 fixes', () => {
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
  beforeEach(() => { outbox.length = 0; texts.length = 0; reads.length = 0; modelDown = false; slow = null; failStatus = 400; });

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

  // ── 3. Which provider errors go to a person ──────────────────────────────────
  it.each([400, 413, 422])('a %s for one reply hands it to a person', async (status) => {
    const w = await world();
    failStatus = status;
    await w.receive('FAILS please call me');
    await w.run();
    expect((await w.current()).status).toBe('WAITING_HUMAN');
    expect(outbox).toEqual([]);
  });

  it.each([401, 403, 404, 408, 429, 500, 503, undefined])('status %s is retried, nothing is sent and the lead is not handed over', async (status) => {
    const w = await world();
    failStatus = status as number | undefined;
    await w.receive('FAILS please call me');
    await passes(w, 3);
    expect((await w.current()).status).toBe('ACTIVE');
    expect(reads.length).toBe(3);
    expect(outbox).toEqual([]);
  });

  // ── 4. A person's decision ───────────────────────────────────────────────────
  it('a decision covers that email only: a later one that cannot be read holds again, and a later stop stops', async () => {
    const w = await world();
    await old(w);
    failStatus = 500;
    await w.receive('FAILS old one', undefined, {});
    await passes(w, 2);
    expect(outbox).toEqual([]);
    await pauseResume(w);
    await w.run(after(2000));
    expect(outbox).toHaveLength(1);
    const [first] = await checks(w);
    expect(first).toMatchObject({ verdict: 'UNREADABLE', decidedByUserId: w.o.userId });
    await w.receive('FAILS a second one');
    await w.run(after(60 * 24 * 10));
    expect(outbox).toHaveLength(1);
    expect((await checks(w)).filter((c: any) => c.decidedAt)).toHaveLength(1);
  });

  it('a stop already read stays a stop whatever a person resumes', async () => {
    const w = await world();
    await w.receive('STOPNOW');
    await w.run();
    expect((await aiRepService.enroll(w.o.tenantId, [w.lead.id], w.actor))[0].enrolled).toBe(false);
    expect(outbox).toEqual([]);
    expect((await checks(w))[0]).toMatchObject({ verdict: 'STOP', decidedAt: null });
  });

  it('P4-R12-BUG-4: resumed during an outage, the model is back before the retry time: the "stop" is not read first', async () => {
    const w = await world();
    await old(w);
    modelDown = true;
    await w.receive('STOPNOW');
    await passes(w, 4, DUE, 200);
    await pauseResume(w);
    modelDown = false;
    expect((await w.run(after(601))).outcome).not.toBe('not_due');
    expect(outbox).toEqual([]);
  });

  it('P4-R12-BUG-5: the daily notice named another lead, yet resuming this one is recorded as the owner\'s decision', async () => {
    const w = await world();
    const two = await w.addLead();
    await old(w);
    await prisma.aiRepEnrollment.update({ where: { id: two.row.id }, data: { lastInboundAt: NOW } });
    modelDown = true;
    await w.receive('one');
    await w.receive('two', two.lead.email);
    await w.run();
    await processEnrollment(two.row.id, DUE);
    expect(await w.notices()).toHaveLength(1);
    const row = await prisma.aiRepMailCheck.findFirst({ where: { tenantId: w.o.tenantId, leadId: two.lead.id } });
    expect(row.toldAt).toBeNull();
  });

  // ── 5. Notices and the read limit ────────────────────────────────────────────
  it('waiting reply: no notice within the hour, one per lead per outage, a new one at the next outage', async () => {
    const w = await world();
    const titles = async () => (await w.notices()).filter((n: any) => n.title === 'A reply has been waiting over an hour').length;
    modelDown = true;
    const at = after(-30);
    await w.receive('are you there?', w.lead.email, { receivedAt: at });
    await w.run(DUE);
    expect(await titles()).toBe(0);
    await passes(w, 5, after(60), 200);
    expect(await titles()).toBe(1);
    modelDown = false;
    await w.run(after(2000));
    await prisma.aiRepEnrollment.update({ where: { id: w.row.id }, data: { status: 'ACTIVE', pendingDraft: null } });
    modelDown = true;
    await w.receive('hello again', w.lead.email, { receivedAt: after(3000) });
    await passes(w, 3, after(3100), 200);
    expect(await titles()).toBe(2);
  });

  it('30 old emails a minute for one business, and every waiting lead gets its turn', async () => {
    const w = await world();
    const leads = [{ lead: w.lead, row: w.row }];
    for (let i = 0; i < 7; i++) leads.push(await w.addLead());
    for (const l of leads) {
      await prisma.aiRepEnrollment.update({ where: { id: l.row.id }, data: { lastInboundAt: NOW } });
      for (let i = 0; i < 10; i++) await w.receive(`note ${i}`, l.lead.email);
    }
    const perMinute: number[] = [];
    for (let minute = 0; minute < 6; minute++) {
      const before = reads.length;
      // As the worker would: those waiting longest first.
      const due = await prisma.aiRepEnrollment.findMany({ where: { tenantId: w.o.tenantId, status: 'ACTIVE', nextActionAt: { lte: after(minute * 2) } }, orderBy: { nextActionAt: 'asc' } });
      for (const row of due) await processEnrollment(row.id, after(minute * 2));
      perMinute.push(reads.length - before);
    }
    expect(Math.max(...perMinute)).toBeLessThanOrEqual(STOP_READS_PER_TENANT_TICK);
    expect(reads.length).toBe(80);
    expect(outbox.sort()).toEqual(leads.map((l) => l.lead.email).sort());
  });

  // ── 6. Deletion ──────────────────────────────────────────────────────────────
  it('check records go with their email and their lead', async () => {
    const w = await world();
    const a = await w.receive('one');
    await w.receive('two');
    await old(w);
    await w.run();
    expect(await checks(w)).toHaveLength(2);
    await prisma.email.delete({ where: { id: a.id } });
    expect(await checks(w)).toHaveLength(1);
    await prisma.aiRepEvent.deleteMany({ where: { tenantId: w.o.tenantId } });
    await prisma.aiRepEnrollment.deleteMany({ where: { tenantId: w.o.tenantId } });
    await prisma.lead.delete({ where: { id: w.lead.id } });
    expect(await checks(w)).toHaveLength(0);
  });

  // ── 8. The accepted choice on a colleague, thread matching off ───────────────
  const offThread = { threadMatchEnabled: false };
  it('off: a colleague the AI is working says stop in the thread: both are blocked and nothing is sent', async () => {
    const w = await world({}, offThread);
    const colleague = await w.addLead();
    await w.receive('STOPNOW', colleague.lead.email);
    await w.run();
    expect(outbox).toEqual([]);
    expect(await w.blocked()).toEqual([w.lead.email, colleague.lead.email].sort());
  });

  it.each(['no lead record', 'a lead with a finished run', 'a lead never added'])('off: a colleague with %s does not count', async (kind) => {
    const w = await world({}, offThread);
    let from = `peer-${randomUUID().slice(0, 6)}@acme-qa.com`;
    if (kind === 'a lead never added') await prisma.lead.create({ data: { tenantId: w.o.tenantId, firstName: 'P', lastName: 'Q', email: from } });
    if (kind === 'a lead with a finished run') {
      const c = await w.addLead();
      from = c.lead.email;
      await prisma.aiRepEnrollment.update({ where: { id: c.row.id }, data: { status: 'COMPLETED', outcome: 'NO_RESPONSE' } });
    }
    await w.receive('STOPNOW', from);
    await w.run();
    expect(reads).toHaveLength(0);
    expect(outbox).toEqual([w.lead.email]);
    expect(await w.blocked()).toEqual([]);
  });

  // ── 1. Ways round the fixes ──────────────────────────────────────────────────
  it('a stop in the middle of a very long email holds the lead: it is not taken as clear', async () => {
    const w = await world();
    await old(w);
    await w.receive(`${'a line of their own text\n'.repeat(600)}STOPNOW\n${'another line of their text\n'.repeat(600)}`);
    await passes(w, 2);
    expect(outbox).toEqual([]);
    expect((await checks(w))[0].verdict).toBe('TOO_LONG');
  });

  it('accepted caution: a stop from an address written to by mistake blocks the corrected address too, until a person lifts the block', async () => {
    const w = await world({ status: 'COMPLETED', outcome: 'NO_RESPONSE', endedAt: NOW, nextActionAt: null });
    await w.receive('STOPNOW you have the wrong address, I am not Lena');
    const right = `right-${w.lead.email}`;
    await prisma.lead.update({ where: { id: w.lead.id }, data: { email: right } });
    await w.again();
    await w.run();
    expect(await w.blocked()).toContain(right);
    expect(outbox).toEqual([]);
  });

  it('a question at the top and a stop past the first 3,000 characters: no answer and no later step go out', async () => {
    for (const approveFirst of [false, true]) {
      const w = await world({}, { mode: approveFirst ? 'APPROVE_FIRST' : 'AUTOPILOT' });
      outbox.length = 0;
      await w.receive(`What does it cost?\n${'a line of their own text\n'.repeat(200)}STOPNOW`);
      await passes(w, 3);
      expect(outbox).toEqual([]);
    }
  });

  it('a provider that answers 400 to everything: replies go to a person, and no lead with unread mail is emailed', async () => {
    const w = await world();
    const two = await w.addLead();
    await old(w);
    await prisma.aiRepEnrollment.update({ where: { id: two.row.id }, data: { lastInboundAt: NOW } });
    await w.receive('FAILS old mail', two.lead.email);
    await w.receive('FAILS new mail', w.lead.email, { receivedAt: after(10) });
    await w.run();
    await processEnrollment(two.row.id, DUE);
    expect(outbox).toEqual([]);
    expect((await w.current()).status).toBe('WAITING_HUMAN');
  });
});
