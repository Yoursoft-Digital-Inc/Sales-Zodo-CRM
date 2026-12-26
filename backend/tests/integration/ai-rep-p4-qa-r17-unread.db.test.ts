/**
 * QA 2 (round 17): variations on 62e065bc (one unreadable email no longer hides the others; an unsubscribe by link is noted
 * on the lead). Harness as in ai-rep-p4-qa-r15-decided.db.test.ts. P4-R17-BUG-1 was accepted as a known limit; its cases describe it.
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

d('QA R17: variations on reading unread emails and on unsubscribing by link', () => {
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

  const events = (w: World, type: string) => prisma.aiRepEvent.findMany({ where: { tenantId: w.o.tenantId, type } });
  /** Emails a person has already decided about (they never read), newest last, all handled. */
  const mails = async (w: World, texts: string[], { handled = true } = {}) => {
    for (const [i, text] of texts.entries()) {
      const mail = await w.receive(text, undefined, { receivedAt: after(i) });
      if (text.includes('FAILS')) await prisma.aiRepMailCheck.create({ data: { tenantId: w.o.tenantId, leadId: w.lead.id, emailId: mail.id, verdict: 'UNREADABLE', attempts: 3, toldAt: NOW, decidedAt: NOW, decidedByUserId: w.o.userId } });
    }
    if (handled) await w.handledUpTo(after(200));
  };
  const nothingSentAndBlocked = async (w: World) => {
    expect(outbox).toEqual([]);
    expect(texts).toEqual([]);
    expect(await w.blocked()).toContain(w.lead.email);
  };

  describe('two emails that always fail, not decided', () => {
    it.each([
      ['stop older than both', ['STOPNOW', 'FAILS a', 'FAILS b']],
      ['stop between them', ['FAILS a', 'STOPNOW', 'FAILS b']],
      ['stop newer than both', ['FAILS a', 'FAILS b', 'STOPNOW']],
    ])('%s (handled mail): the stop is found, nothing is sent', async (_n, list) => {
      const w = await world();
      failStatus = 500;
      for (const [i, text] of list.entries()) await w.receive(text, undefined, { receivedAt: after(i) });
      await w.handledUpTo(after(200));
      await passes(w, 8, after(300), 20);
      await nothingSentAndBlocked(w);
    });

    it.each([
      ['stop older than both', ['STOPNOW', 'FAILS a', 'FAILS b']],
      ['stop between them', ['FAILS a', 'STOPNOW', 'FAILS b']],
    ])('%s (unhandled replies): the stop is found, nothing is sent', async (_n, list) => {
      const w = await world();
      await old(w);
      failStatus = 500;
      for (const [i, text] of list.entries()) await w.receive(text, undefined, { receivedAt: after(i) });
      await passes(w, 8, after(300), 20);
      await nothingSentAndBlocked(w);
    });

    it('no stop: the lead is held while nobody decided, and contacted after a person resumes', async () => {
      const w = await world();
      await old(w);
      failStatus = 500;
      await w.receive('thanks, send me the details', undefined, { receivedAt: after(0) });
      await w.receive('FAILS a', undefined, { receivedAt: after(1) });
      await w.receive('FAILS b', undefined, { receivedAt: after(2) });
      await passes(w, 8, after(300), 200);
      expect(outbox).toEqual([]);
      await pauseResume(w);
      await passes(w, 8, after(3000), 200);
      // Only the email the owner was told about is decided. The other one holds until a later notice (one a day) names it.
      expect(outbox).toEqual([]);
      await prisma.notification.updateMany({ where: { tenantId: w.o.tenantId }, data: { createdAt: after(-60 * 48, new Date()) } });
      await passes(w, 4, after(6000), 200);
      await pauseResume(w);
      await passes(w, 8, after(9000), 200);
      expect(reads.some((t) => t.includes('send me the details'))).toBe(true);
      expect(outbox).toContain(w.lead.email);
    });
  });

  describe('an outage with several unread emails', () => {
    it.each([0, 1, 2, 3, 4])('the stop is email %i of five: nothing is sent during the outage or after it', async (at) => {
      const w = await world();
      await old(w);
      modelDown = true;
      for (let i = 0; i < 5; i++) await w.receive(i === at ? 'STOPNOW' : `note ${i}`, undefined, { receivedAt: after(i) });
      await passes(w, 4, after(10), 20);
      expect(outbox).toEqual([]);
      modelDown = false;
      await passes(w, 12, after(400), 200);
      await nothingSentAndBlocked(w);
    });

    it('the same after a person resumed during the outage: the stop is still read once the model is back', async () => {
      const w = await world();
      await old(w);
      modelDown = true;
      await w.receive('STOPNOW', undefined, { receivedAt: after(0) });
      for (let i = 1; i < 4; i++) await w.receive(`note ${i}`, undefined, { receivedAt: after(i) });
      await passes(w, 4);
      await pauseResume(w);
      modelDown = false;
      await passes(w, 6, after(3000));
      await nothingSentAndBlocked(w);
    });
  });

  describe('a decided, unreadable newest reply', () => {
    it('two of them on top of a question: the question is answered exactly once, however many passes follow', async () => {
      const w = await world();
      await old(w);
      failStatus = 500;
      await mails(w, ['how much is it?', 'FAILS a', 'FAILS b'], { handled: false });
      await passes(w, 4, DUE, 2);
      expect((await events(w, 'REPLY_RECEIVED'))).toHaveLength(1);
      expect(outbox).toEqual([w.lead.email]);
    });

    it('a stop under it: nothing is sent', async () => {
      const w = await world();
      await old(w);
      failStatus = 500;
      await mails(w, ['STOPNOW', 'FAILS a'], { handled: false });
      await passes(w, 3, DUE, 2);
      await nothingSentAndBlocked(w);
    });

    it('a colleague writing under it (thread matching on) is handed to a person, nothing is sent', async () => {
      const w = await world({}, { threadMatchEnabled: true });
      await old(w);
      failStatus = 500;
      await w.receive('can you call me about this?', 'colleague@other-qa.com', { receivedAt: after(0) });
      await mails(w, ['FAILS a'], { handled: false });
      await passes(w, 3, DUE, 2);
      expect(outbox).toEqual([]);
      expect((await w.current()).status).toBe('WAITING_HUMAN');
    });
  });

  describe('more unread emails than one pass reads, with a stop', () => {
    it.each([['model up', false], ['model down at first', true]])('14 emails, the oldest asks to stop (%s): nothing is sent', async (_n, outage) => {
      const w = await world();
      modelDown = outage;
      await w.receive('STOPNOW', undefined, { receivedAt: after(0) });
      for (let i = 1; i < 14; i++) await w.receive(`note ${i}`, undefined, { receivedAt: after(i) });
      await w.handledUpTo(after(200));
      await passes(w, 3, after(300), 20);
      modelDown = false;
      await passes(w, 20, after(600), 200);
      await nothingSentAndBlocked(w);
    });
  });

  describe('more decided, never-reading emails than one pass reads', () => {
    it('10 of them, all decided by a person: the lead is contacted', async () => {
      const w = await world();
      failStatus = 500;
      await mails(w, Array.from({ length: 10 }, (_, i) => `FAILS ${i}`));
      await passes(w, 12, after(300), 200);
      expect(outbox).toContain(w.lead.email);
    });

    // P4-R17-BUG-1, accepted as a known limit: from eleven on, a pass cannot reach them all and the lead waits.
    it.each([11, 25])('known limit, %i of them: nothing is sent and the lead stays held', async (n) => {
      const w = await world();
      failStatus = 500;
      await mails(w, Array.from({ length: n }, (_, i) => `FAILS ${i}`));
      await passes(w, 12, after(300), 200);
      expect(outbox).toEqual([]);
      expect(texts).toEqual([]);
      expect(await w.current()).toMatchObject({ status: 'ACTIVE', outcome: null });
    });
  });

  describe('unsubscribing with the link', () => {
    const { unsubscribeToken } = require('../../src/modules/ai-agent/outreach.service');
    const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
    let base = '';
    let server: any;
    beforeAll(async () => {
      const express = require('express');
      const { unsubscribePublicRoutes } = require('../../src/modules/ai-agent/unsubscribe.public-routes');
      server = express().use(unsubscribePublicRoutes).listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      base = `http://127.0.0.1:${server.address().port}/unsubscribe/`;
    });
    afterAll(async () => { await new Promise((r) => server.close(r)); });

    const press = async (token: string, method = 'POST') => (await fetch(base + token, { method })).status;
    const link = (w: World) => unsubscribeToken(w.o.tenantId, w.lead.email);
    const results = async (w: World) => {
      const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      return (await getResults(w.o.tenantId, { from: day(-60), to: day(1) })).optOuts.find((o: any) => o.channel === 'EMAIL');
    };
    const ended = { status: 'COMPLETED', outcome: 'NO_RESPONSE', nextActionAt: null };
    const emailed = async (w: World, lead: any, row: any) =>
      prisma.aiRepEvent.create({ data: { tenantId: w.o.tenantId, enrollmentId: row.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', createdAt: new Date('2026-12-03T14:00:00Z') } });

    it('two leads at one address, both emailed: one note each, and two of two in the results', async () => {
      const w = await world(ended);
      const two = await w.addLead();
      await prisma.lead.update({ where: { id: two.lead.id }, data: { email: ` ${w.lead.email.toUpperCase()} ` } });
      await emailed(w, two.lead, two.row);
      expect(await press(link(w))).toBe(200);
      expect(await press(link(w))).toBe(200);
      const noted = await events(w, 'OPT_OUT');
      expect(noted.map((e: any) => e.leadId).sort()).toEqual([w.lead.id, two.lead.id].sort());
      expect(await results(w)).toMatchObject({ contacted: 2, optedOut: 2 });
    });

    it('pressed five times at once: one note, and the address is blocked', async () => {
      const w = await world(ended);
      // Presses that collide on the do-not-email row answer 500 ("Try again"): that upsert is older than this change.
      const codes = await Promise.all(Array.from({ length: 5 }, () => press(link(w))));
      console.info('concurrent presses answered', codes.join(','));
      expect(codes).toContain(200);
      expect(await events(w, 'OPT_OUT')).toHaveLength(1);
      expect(await w.blocked()).toEqual([w.lead.email]);
    });

    it('re-engagement treats the note as a "no", also if the address is later taken off the do-not-email list', async () => {
      const { reengageBlockedNow } = require('../../src/modules/ai-rep/ai-rep.reengage');
      const w = await world(ended);
      expect(await reengageBlockedNow(await w.current(), w.lead, DUE)).toBeNull();
      await press(link(w));
      await prisma.emailSuppression.deleteMany({ where: { tenantId: w.o.tenantId } });
      expect(await reengageBlockedNow(await w.current(), w.lead, DUE)).not.toBeNull();
    });

    it('opening the link without pressing the button notes and blocks nothing', async () => {
      const w = await world(ended);
      expect(await press(link(w), 'GET')).toBe(200);
      expect(await events(w, 'OPT_OUT')).toHaveLength(0);
      expect(await w.blocked()).toEqual([]);
    });

    it('a tampered link does nothing for either business', async () => {
      const a = await world(ended);
      const b = await world(ended);
      const token: string = link(a);
      const flip = (i: number) => token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1);
      const forged = [
        flip(3), flip(token.length - 3), token.slice(0, -4), `${token}x`, 'nonsense',
        // the payload of one business with the signature of another
        `${link(b).split('.')[0]}.${token.split('.').slice(1).join('.')}`,
        `${Buffer.from(JSON.stringify({ t: b.o.tenantId, e: a.lead.email })).toString('base64url')}.${token.split('.').slice(1).join('.')}`,
      ];
      for (const bad of forged) expect([bad, (await press(bad)) >= 400]).toEqual([bad, true]);
      for (const w of [a, b]) {
        expect(await events(w, 'OPT_OUT')).toHaveLength(0);
        expect(await w.blocked()).toEqual([]);
      }
    });

    it('another business with a lead at the same address sees nothing', async () => {
      const a = await world(ended);
      const b = await world(ended);
      await prisma.lead.update({ where: { id: b.lead.id }, data: { email: a.lead.email } });
      expect(await press(link(a))).toBe(200);
      expect(await events(a, 'OPT_OUT')).toHaveLength(1);
      expect(await events(b, 'OPT_OUT')).toHaveLength(0);
      expect(await b.blocked()).toEqual([]);
      expect(await results(b)).toMatchObject({ contacted: 1, optedOut: 0 });
      expect(await results(a)).toMatchObject({ contacted: 1, optedOut: 1 });
    });

    it('a lead the AI never emailed is not counted', async () => {
      const w = await world(ended);
      const other = await w.addLead();
      expect(await press(unsubscribeToken(w.o.tenantId, other.lead.email))).toBe(200);
      expect(await events(w, 'OPT_OUT')).toHaveLength(0);
      expect(await results(w)).toMatchObject({ contacted: 1, optedOut: 0 });
    });

    it('a lead who already asked to stop by email is not counted a second time', async () => {
      const w = await world();
      await w.receive('STOPNOW');
      await w.run();
      const before = await results(w);
      expect(await press(link(w))).toBe(200);
      expect(await results(w)).toEqual(before);
    });
  });
});
