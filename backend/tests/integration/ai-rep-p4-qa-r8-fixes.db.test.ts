/**
 * QA 2 (round 8): re-check of the round 6 and 7 fixes and of the D4/D5 shared base (bf9d1b6b). Real database, engine,
 * services, classifier, writer and reports; only the model, the mail transport and the guard's verdict are stubbed.
 * Expected values come from the rules. Tests named P4-R8-BUG-* are findings and fail until fixed. Tests named LIMIT-*
 * are the three cases the developer once listed as limits, closed by the check before every contact.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

const asked: Array<{ name: string; user: string }> = [];
let modelDown = false;
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  countTokens: jest.fn(async () => undefined),
  openai: () => ({
    chat: {
      completions: {
        create: jest.fn(async (args: any) => {
          const name = String(args.response_format?.json_schema?.name);
          const user = String(args.messages[args.messages.length - 1].content);
          asked.push({ name, user });
          if (modelDown) throw new Error('QA: model down');
          let out: Record<string, unknown> = {};
          if (name === 'ai_rep_reply') {
            // As the prompt asks: the newest reply is classified; earlier ones are context.
            const reply = user.split('<reply>')[1].split('</reply>')[0].split('--- Earlier')[0];
            const category = reply.includes('STOPNOW') ? 'unsubscribe' : reply.includes('AWAY') ? 'out_of_office' : reply.includes('NOTKEEN') ? 'not_interested' : reply.includes('QUESTION') ? 'question' : 'interested';
            out = { category, summary: 'wrote back', answer: category === 'question' ? { subject: 'Re: Hello', body: 'It is 10 dollars.' } : null, confident: true };
          } else if (name === 'ai_rep_message_reply') {
            out = { category: user.includes('NOTKEEN') ? 'not_interested' : user.includes('NEXTMONTH') ? 'other' : 'interested', summary: 'texted', answer: '', confident: true, stopAll: false };
          } else if (name === 'ai_rep_next_move') {
            out = { what_they_want: 'x', thinking: 'later', move: user.includes('NEXTMONTH') && user.includes('<channel>SMS') ? 'follow_up_later' : 'hand_over', follow_up_days: 30, message: '', call_at: '', cancel_call: false, lead_phone: '', lead_time_zone: '', facts_supported: true };
          } else if (name === 'email_draft') out = { subject: 'Following up', body: 'Just checking in.' };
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
      const messageId = `<sent-${require('crypto').randomUUID()}@zodo-qa.test>`;
      const row = await prisma.email.create({ data: { tenantId, mailboxOwnerUserId: userId, messageId, fromAddress: 'rep@zodo-qa-sender.test', toAddresses: data.toAddresses, subject: data.subject, bodyText: data.bodyText, status: 'SENT', folder: 'SENT', leadId: data.leadId ?? null } });
      outbox.push(data.toAddresses[0].email);
      return { id: row.id };
    }),
  },
}));
jest.mock('../../src/modules/ai-rep/ai-rep.step-brain', () => ({ decideStep: jest.fn(async () => null) }));
jest.mock('../../src/modules/ai-rep/booking/booking.hooks', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/booking/booking.hooks'),
  onMeetingBooked: jest.fn(async () => undefined),
}));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
  ownerMailboxReady: jest.fn(async () => true),
}));

const d = dbEnabled() ? describe : describe.skip;

d('QA R8: fixes re-check and D4/D5 base', () => {
  jest.setTimeout(240_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { findNewReplies } = require('../../src/modules/ai-rep/ai-rep.replies');
  const { applyCallResult } = require('../../src/modules/ai-rep/ai-rep.call-results');
  const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
  const { saveIntroTest, introTestReport } = require('../../src/modules/ai-rep/ai-rep.intro-test');
  const { answerStatsByHour } = require('../../src/modules/ai-rep/ai-rep.best-time');
  const { callTimeZone, validTimeZone, localParts } = require('../../src/modules/ai-rep/ai-rep.guard');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  const { getSettings, updateSettings } = require('../../src/modules/ai-rep/ai-rep.settings');
  const { emailsService } = require('../../src/modules/emails/emails.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');
  const STARTED = new Date('2026-12-02T00:00:00Z');
  const DUE = new Date('2026-12-20T00:00:00Z');

  afterAll(async () => {
    for (const o of owners) {
      await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.mailAccount.deleteMany({ where: { tenantId: o.tenantId } });
    }
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => { asked.length = 0; outbox.length = 0; modelDown = false; });

  async function world(settings: Record<string, unknown> = {}, extra: { enrollment?: Record<string, unknown> } = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: {
        tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6], threadMatchEnabled: true,
        knowledge: { pitch: 'We build CRMs', callToAction: 'a call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] },
        plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'EMAIL', day: 3 }, { channel: 'EMAIL', day: 7 }], ...settings,
      },
    });
    const account = await prisma.mailAccount.create({ data: { tenantId: o.tenantId, ownerUserId: o.userId, address: `sales-${randomUUID().slice(0, 6)}@ourco.test` } });
    const tag = randomUUID().slice(0, 8);
    const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, assignedToId: o.employeeId, firstName: 'Lena', lastName: 'Lead', email: `lena-${tag}@acme-qa.com`, phone: '+14165550100', timezone: 'America/Toronto' } });
    const enrollment = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, ownerEmployeeId: o.employeeId, status: 'ACTIVE', step: 1, planStep: 1, product: 'Zodo CRM', startedAt: STARTED, nextActionType: 'EMAIL', nextActionAt: DUE, ...(extra.enrollment ?? {}) },
    });
    const messageId = `<ai-${tag}@zodo-qa.test>`;
    const sent = await prisma.email.create({ data: { tenantId: o.tenantId, messageId, fromAddress: account.address, toAddresses: [{ email: lead.email, name: '' }], subject: 'Hello', bodyText: 'Body', status: 'SENT', folder: 'SENT', leadId: lead.id, mailboxOwnerUserId: o.userId } });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: enrollment.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', emailId: sent.id, createdAt: new Date('2026-12-03T14:00:00Z') } });
    const colleague = `boss-${tag}@acme-qa.com`;
    let minute = 0;
    const receive = (from: string, bodyText: string, more: Record<string, unknown> = {}) =>
      prisma.email.create({ data: { tenantId: o.tenantId, mailboxOwnerUserId: o.userId, fromAddress: from, threadId: messageId, toAddresses: [{ email: account.address, name: '' }], subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date(Date.parse('2026-12-05T10:00:00Z') + 60_000 * minute++), ...more } });
    const text = (body: string) =>
      prisma.aiRepMessage.create({ data: { tenantId: o.tenantId, leadId: lead.id, enrollmentId: enrollment.id, channel: 'SMS', direction: 'INBOUND', sentBy: 'LEAD', body, fromNumber: '+14165550100', toNumber: '+14165550999', status: 'RECEIVED', createdAt: new Date('2026-12-05T12:00:00Z') } });
    const row = () => prisma.aiRepEnrollment.findUnique({ where: { id: enrollment.id } });
    const dne = async () => (await prisma.emailSuppression.findMany({ where: { tenantId: o.tenantId } })).map((s: any) => s.email).sort();
    const run = (at: Date = NOW) => processEnrollment(enrollment.id, at);
    const events = (type: string) => prisma.aiRepEvent.findMany({ where: { tenantId: o.tenantId, type }, orderBy: { createdAt: 'asc' } });
    const actor = { userId: o.userId, employeeId: o.employeeId, roleName: 'Owner', isAdmin: true, system: true };
    return { o, account, lead, enrollment, colleague, messageId, receive, text, row, dne, run, events, actor };
  }

  // ── Round 7 fixes: the ways around them ──────────────────────────────────────
  it('BUG-1: a model failure while reading after the end still tells the owner and links the mail', async () => {
    const w = await world({ smsEnabled: true });
    const mail = await w.receive(w.colleague, 'STOPNOW');
    await w.text('NOTKEEN');
    // The text classifier works; the email classifier gives its failure value.
    const replies = require('../../src/modules/ai-rep/ai-rep.replies');
    const spy = jest.spyOn(replies, 'classifyReply').mockResolvedValue({ category: 'other', summary: '', answer: null, confident: false });
    try {
      expect((await w.run()).detail).toBe('not_interested');
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect((await w.events('REPLY_RECEIVED')).filter((e: any) => e.metadata?.afterEnd)).toHaveLength(1);
    expect((await prisma.email.findUnique({ where: { id: mail.id } })).leadId).toBe(w.lead.id);
    expect(await prisma.notification.count({ where: { tenantId: w.o.tenantId, title: { contains: 'also wrote' } } })).toBe(1);
  });

  it('P4-R8-BUG-1: a colleague\'s "stop" followed by an away message in the same check: the stop is lost and the AI writes again', async () => {
    const w = await world();
    await w.receive(w.colleague, 'STOPNOW please');
    await w.receive(w.colleague, 'AWAY until Monday');
    await w.run();
    await w.run(new Date(DUE.getTime() + 3_600_000));
    expect({ suppressed: await w.dne(), mailedAfterStop: outbox }).toEqual({ suppressed: [w.colleague, w.lead.email].sort(), mailedAfterStop: [] });
  });

  it('P4-R8-BUG-1: the same when the lead\'s own reply holds both back to the next check', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'QUESTION price?');
    await w.receive(w.colleague, 'STOPNOW please');
    await w.receive(`assistant-${w.colleague}`, 'thanks, noted');
    await w.run();
    await w.run();
    expect(await w.dne()).toContain(w.lead.email);
  });

  it('P4-R8-BUG-2: a call result ends the run while an email with "stop" is unread: it is never read', async () => {
    const w = await world({ callsEnabled: true, voiceAgentId: 'agent-test' });
    const mail = await w.receive(w.lead.email, 'STOPNOW');
    const call = await prisma.aiRepCall.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, idempotencyKey: randomUUID(), platformCallId: `p-${randomUUID()}`, toNumber: '+14165550100', startedAt: NOW } });
    await applyCallResult(w.o.tenantId, call.id, { type: 'call.summarized', callId: call.platformCallId, status: 'COMPLETED', salesOutcome: 'NOT_INTERESTED', summary: 'no' }, NOW);
    expect((await w.row()).status).toBe('STOPPED');
    await w.run();
    expect({ suppressed: await w.dne(), read: (await w.events('REPLY_RECEIVED')).length, mail: Boolean(mail) }).toEqual({ suppressed: [w.lead.email], read: 1, mail: true });
  });

  it('BUG-4: 20 newer mails that carry the thread headers but are never matched (bounces) do not push a colleague\'s "stop" out', async () => {
    const w = await world();
    await w.receive(w.colleague, 'STOPNOW');
    for (let i = 0; i < 19; i++) await w.receive('mailer-daemon@acme-qa.com', `bounce ${i}`);
    expect(await findNewReplies(await w.row(), w.lead, { byThread: true })).toHaveLength(1);
  });

  it('P4-R8-BUG-3: 20 or more never-matched mails with the thread headers hide a colleague\'s "stop"', async () => {
    const w = await world();
    await w.receive(w.colleague, 'STOPNOW');
    for (let i = 0; i < 20; i++) await w.receive('mailer-daemon@acme-qa.com', `bounce ${i}`);
    expect(await findNewReplies(await w.row(), w.lead, { byThread: true })).toHaveLength(1);
  });

  // ── lastInboundAt ────────────────────────────────────────────────────────────
  it('cursor: an older email is handled once after a text, never twice', async () => {
    const w = await world({ smsEnabled: true });
    await w.receive(w.lead.email, 'QUESTION price?');
    await w.text('hello');
    for (let i = 0; i < 4; i++) await w.run();
    expect((await w.events('REPLY_RECEIVED'))).toHaveLength(1);
    expect(outbox.length).toBeLessThanOrEqual(1);
  });

  it('P4-R8-BUG-4: an older away message read after a text "next month" pulls the next contact back to a few days', async () => {
    const w = await world({ smsEnabled: true });
    await w.receive(w.lead.email, 'AWAY until Monday');
    await w.text('NEXTMONTH please contact me next month');
    await w.run();
    const asked30 = (await w.row()).nextActionAt;
    expect(asked30.getTime()).toBeGreaterThan(NOW.getTime() + 29 * 86_400_000);
    await w.run();
    expect((await w.row()).nextActionAt).toEqual(asked30);
  });

  // ── Developer 1's three former limits, now covered by the check before every contact (995618fc) ─
  const stoppedNothingSent = async (w: Awaited<ReturnType<typeof world>>, addresses: string[]) => {
    expect(await w.row()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    expect(await w.dne()).toEqual(addresses.slice().sort());
    expect(outbox).toEqual([]);
  };
  const addAgain = async (w: Awaited<ReturnType<typeof world>>) => {
    expect((await aiRepService.enroll(w.o.tenantId, [w.lead.id], w.actor))[0].enrolled).toBe(true);
    await w.run(new Date(Date.now() + 60_000));
  };

  it('LIMIT-1: a person stops the lead with a "stop" unread; added again, the lead is not written to', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'STOPNOW');
    await aiRepService.stop(w.o.tenantId, w.enrollment.id, w.actor);
    await w.run();
    await addAgain(w);
    await stoppedNothingSent(w, [w.lead.email]);
  });

  it('LIMIT-2: a "stop" that arrives after the run ended is noticed when the lead is added again', async () => {
    const w = await world({}, { enrollment: { status: 'COMPLETED', outcome: 'NO_RESPONSE', endedAt: NOW, nextActionAt: null } });
    await w.receive(w.lead.email, 'STOPNOW');
    expect((await w.run()).outcome).toBe('finished');
    await addAgain(w);
    await stoppedNothingSent(w, [w.lead.email]);
  });

  it('LIMIT-3: an older "stop" behind more than 20 newer messages from others is still found before the next contact', async () => {
    const w = await world();
    await w.receive(w.colleague, 'STOPNOW');
    for (let i = 0; i < 20; i++) await w.receive(w.colleague, `AWAY ${i}`);
    for (let i = 0; i < 6; i++) await w.run(new Date(DUE.getTime() + i * 3_600_000));
    await stoppedNothingSent(w, [w.lead.email, w.colleague]);
  });

  // ── Round 6 fixes ────────────────────────────────────────────────────────────
  it('R6-BUG-1: every stored country and time zone is counted in the hour of the zone the call would use', async () => {
    const at = new Date('2026-12-08T03:30:00Z');
    const cases: Array<[string | null, string | null]> = [
      [null, 'India'], [null, '  united   KINGDOM '], [null, 'U.K.'], [null, 'Canada'], [null, 'Atlantis'], [null, null], ['', 'sg'],
      ['Europe/London', 'India'], ['  Europe/Paris ', null], ['europe/london', 'India'], ['Europe/LONDON', null], ['Not/AZone', 'UAE'],
      ['EST', 'India'], ['EST', 'Canada'], ['UTC', null], ['asia/kolkata', null], ['America/Argentina/Buenos_Aires', 'US'], ['US/Pacific', 'france'], ['Etc/GMT+5', 'netherlands'], ['garbage', 'spain'],
    ];
    const wrong: string[] = [];
    for (const [timezone, country] of cases) {
      const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
      owners.push(o);
      const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'Z', lastName: 'Z', timezone, country } });
      const enrollment = await prisma.aiRepEnrollment.create({ data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE', startedAt: STARTED } });
      await prisma.aiRepCall.create({ data: { tenantId: o.tenantId, enrollmentId: enrollment.id, leadId: lead.id, idempotencyKey: randomUUID(), toNumber: '+1', status: 'COMPLETED', startedAt: at } });
      const zone = callTimeZone({ timezone, country }) ?? validTimeZone(timezone) ?? 'America/Toronto';
      const expected = localParts(at, zone).hour;
      const stats = await answerStatsByHour(o.tenantId, NOW);
      const got = (stats.hours as Array<{ hour: number; placed: number }>).filter((h) => h.placed > 0).map((h) => h.hour);
      if (got.length !== 1 || got[0] !== expected) wrong.push(`${JSON.stringify([timezone, country])}: expected ${expected} (${zone}), got ${got}`);
    }
    expect(wrong).toEqual([]);
  });

  it('P4-R8-BUG-5: version stored by a failed attempt, test then switched off, approved draft is still counted as that version', async () => {
    const w = await world({ mode: 'APPROVE_FIRST' }, { enrollment: { step: 0, planStep: 0, nextActionAt: NOW } });
    await saveIntroTest(w.o.tenantId, w.o.userId, { enabled: true, a: 'OPENING-A', b: 'OPENING-B' });
    modelDown = true;
    await w.run();
    modelDown = false;
    await saveIntroTest(w.o.tenantId, w.o.userId, { enabled: false, a: 'OPENING-A', b: 'OPENING-B' });
    await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { nextActionAt: NOW } });
    asked.length = 0;
    expect((await w.run()).outcome).toBe('draft_ready');
    expect(asked.find((a) => a.name === 'email_draft')!.user).not.toContain('OPENING-');
    await aiRepService.approve(w.o.tenantId, w.enrollment.id, undefined, w.actor);
    const report = await introTestReport(w.o.tenantId);
    expect(report.variants.map((v: any) => v.sends)).toEqual([0, 0]);
  });

  // ── The base (bf9d1b6b) ──────────────────────────────────────────────────────
  it('R14 by hand: a re-added lead counts only what happened in its current run', async () => {
    const w = await world();
    const ev = (type: string, createdAt: string, more: Record<string, unknown> = {}) =>
      prisma.aiRepEvent.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type, summary: type, channel: 'EMAIL', createdAt: new Date(createdAt), ...more } });
    await ev('REPLY_RECEIVED', '2026-12-04T10:00:00Z');
    await ev('CALL_STARTED', '2026-12-04T11:00:00Z', { channel: 'CALL' });
    await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { status: 'COMPLETED', outcome: 'NO_RESPONSE' } });
    const now = new Date(Date.now() + 60_000);
    const report = async () => {
      const r = await getResults(w.o.tenantId, { days: 60 }, now);
      return { funnel: r.funnel.stages.map((s: any) => s.count), steps: r.steps.map((s: any) => [s.channel, s.step, s.sent, s.replies]) };
    };
    expect(await report()).toEqual({ funnel: [1, 1, 1, 0, 0, 0], steps: [['CALL', 1, 1, 0], ['EMAIL', 1, 1, 1]] });
    const [again] = await aiRepService.enroll(w.o.tenantId, [w.lead.id], w.actor);
    expect(again.enrolled).toBe(true);
    expect(await report()).toEqual({ funnel: [1, 0, 0, 0, 0, 0], steps: [] });
    expect((await w.run(new Date(Date.now() + 60_000))).outcome).toBe('sent');
    expect(await report()).toEqual({ funnel: [1, 1, 0, 0, 0, 0], steps: [['EMAIL', 1, 1, 0]] });
  });

  it('switches off: defaults, an unrelated save keeps them, nothing is marked to come back, the new blocks are empty', async () => {
    const w = await world({}, { enrollment: { step: 3, planStep: 3, nextActionAt: NOW } });
    await updateSettings(w.o.tenantId, w.o.userId, { maxPerTenantPerDay: 77 });
    expect(await getSettings(w.o.tenantId)).toMatchObject({ reengageEnabled: false, reengageAfterDays: 60, knowledgeGapsEnabled: false, maxPerTenantPerDay: 77, threadMatchEnabled: true });
    expect((await w.run()).outcome).toBe('completed');
    expect(await w.row()).toMatchObject({ reengageAllowed: false, reengagedAt: null, reengageCheckAt: null, outcome: 'NO_RESPONSE' });
    const r = await getResults(w.o.tenantId, { days: 30 }, new Date(Date.now() + 1000));
    expect(r.reengage).toMatchObject({ enabled: false, reengaged: 0, waiting: 0 });
    expect(r.gaps).toMatchObject({ enabled: false, measured: false, top: [] });
    for (const bad of [{ reengageAfterDays: 29 }, { reengageAfterDays: 366 }, { reengageAfterDays: 60.5 }]) {
      await expect(updateSettings(w.o.tenantId, w.o.userId, bad)).rejects.toThrow();
    }
  });

  it('switches off: the writer is asked for exactly the instruction it was asked for before the base', async () => {
    const w = await world({}, { enrollment: { step: 2, planStep: 2, nextActionAt: NOW } });
    expect((await w.run()).outcome).toBe('sent');
    const user = asked.find((a) => a.name === 'email_draft')!.user;
    expect(user).toContain("The rep's instruction: Write a brief, polite final note: I will not keep emailing, and they can reply any time if Zodo CRM becomes useful. Under 60 words.");
    expect((await w.events('EMAIL_SENT'))[1].metadata).toMatchObject({ step: 3, stopPromise: true });
  });
});
