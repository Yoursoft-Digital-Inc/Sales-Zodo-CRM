/**
 * QA 2 (round 7): Phase 4 D3, reply matching by thread (criteria T1 to T3) and the merge with the released reply brain
 * and booking step (criterion M3). Real database, real mail parser and IMAP store, real engine, classifier, brain,
 * booking step and email writer. Only the model, the outgoing mail transport and the guard's verdict are stubbed.
 * Expected values come from the rules in P4_PM_PLAN.md and PHASE_4_SMARTER.md. Tests named P4-R7-BUG-* are findings
 * and fail until fixed. Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
const { simpleParser } = require('mailparser');
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-used';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

const asked: Array<{ name: string; user: string }> = [];
let brain: Record<string, unknown> = {};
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
            const reply = user.split('<reply>')[1].split('--- Earlier')[0];
            const category = reply.includes('AWAY') ? 'out_of_office'
              : reply.includes('STOPNOW') ? 'unsubscribe'
              : reply.includes('NOTKEEN') ? 'not_interested'
              : reply.includes('QUESTION') ? 'question'
              : reply.includes('MEET') ? 'meeting_request'
              : reply.includes('PICK') ? 'other'
              : 'interested';
            const answer = category === 'question' ? { subject: 'Re: Hello', body: 'It is 10 dollars.' } : null;
            out = { category, summary: 'wrote back', answer, confident: true };
          } else if (name === 'ai_rep_next_move') {
            out = { what_they_want: 'x', thinking: 'they want it', move: 'reply', follow_up_days: 0, message: 'Happy to help. Does Friday suit you?', call_at: '', cancel_call: false, lead_phone: '', lead_time_zone: '', facts_supported: true, ...brain };
          } else if (name === 'ai_rep_next_contact') {
            out = { thinking: 'as planned', move: 'EMAIL', focus: '', wait_days: 0 };
          } else if (name === 'ai_rep_slot_choice') out = { choice: 1 };
          else if (name === 'email_draft') out = { subject: 'Following up', body: 'Just checking in.' };
          return { usage: null, choices: [{ message: { content: JSON.stringify(out) } }] };
        }),
      },
    },
  }),
}));

/** The outgoing mail transport: stores the sent row as the real service does, with a message id, and records who got it. */
const outbox: Array<{ tenantId: string; to: string; messageId: string; subject: string }> = [];
jest.mock('../../src/modules/emails/emails.service', () => ({
  emailsService: {
    sendEmail: jest.fn(async (tenantId: string, userId: string, data: any) => {
      const { prisma } = require('../../src/config/database');
      const messageId = `<sent-${require('crypto').randomUUID()}@zodo-qa.test>`;
      const row = await prisma.email.create({
        data: { tenantId, mailboxOwnerUserId: userId, messageId, fromAddress: 'rep@zodo-qa-sender.test', toAddresses: data.toAddresses, subject: data.subject, bodyText: data.bodyText, status: 'SENT', folder: 'SENT', sentAt: new Date('2026-12-05T09:00:00Z'), receivedAt: new Date('2026-12-05T09:00:00Z'), leadId: data.leadId ?? null },
      });
      outbox.push({ tenantId, to: data.toAddresses[0].email, messageId, subject: data.subject });
      return { id: row.id };
    }),
  },
}));
jest.mock('../../src/modules/ai-rep/booking/booking.hooks', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/booking/booking.hooks'),
  onMeetingBooked: jest.fn(async () => undefined),
}));
let holdUntil: Date | null = null;
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => (holdUntil ? { ok: false, retryAt: holdUntil, reason: 'outside the sending hours' } : { ok: true })),
  ownerMailboxReady: jest.fn(async () => true),
}));

const d = dbEnabled() ? describe : describe.skip;

d('QA R7: D3 thread matching and M3 merge safety', () => {
  jest.setTimeout(240_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { findNewReplies } = require('../../src/modules/ai-rep/ai-rep.replies');
  const { imapService, referenceIdsOf } = require('../../src/common/services/imap.service');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');
  const NEXT = new Date('2026-12-09T15:10:00Z');
  const LATER = new Date('2026-12-10T15:00:00Z');
  const STARTED = new Date('2026-12-02T00:00:00Z');
  const DUE = new Date('2026-12-20T00:00:00Z');
  const SLOT = '2026-12-14T16:00:00.000Z';

  afterAll(async () => {
    for (const o of owners) {
      await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.mailAccount.deleteMany({ where: { tenantId: o.tenantId } });
    }
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    asked.length = 0;
    outbox.length = 0;
    brain = {};
    holdUntil = null;
  });

  async function world(cfg: { settings?: Record<string, unknown>; booking?: boolean; offered?: boolean; enrollment?: Record<string, unknown>; lead?: Record<string, unknown>; messageId?: string } = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: {
        tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6], threadMatchEnabled: true,
        knowledge: { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] },
        ...(cfg.booking ? { bookingEnabled: true } : {}),
        ...(cfg.settings ?? {}),
      },
    });
    if (cfg.booking) await prisma.aiRepAvailability.create({ data: { tenantId: o.tenantId, userId: o.userId, enabled: true, timezone: 'America/Toronto', bookingToken: randomUUID() } });
    const account = await prisma.mailAccount.create({
      data: { tenantId: o.tenantId, ownerUserId: o.userId, address: `sales-${randomUUID().slice(0, 6)}@ourco.test` },
    });
    const tag = randomUUID().slice(0, 8);
    const lead = await prisma.lead.create({
      data: { tenantId: o.tenantId, firstName: 'Lena', lastName: 'Lead', email: `lena-${tag}@acme-qa.com`, timezone: 'America/Toronto', ...(cfg.lead ?? {}) },
    });
    const enrollment = await prisma.aiRepEnrollment.create({
      data: {
        tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, ownerEmployeeId: o.employeeId, status: 'ACTIVE', step: 1, planStep: 1,
        startedAt: STARTED, nextActionType: 'EMAIL', nextActionAt: DUE,
        ...(cfg.offered ? { offeredSlots: [{ startsAt: SLOT }], offerChannel: 'EMAIL', bookingAttempts: 1 } : {}),
        ...(cfg.enrollment ?? {}),
      },
    });
    const messageId = cfg.messageId ?? `<ai-${tag}@zodo-qa.test>`;
    const sent = await prisma.email.create({
      data: { tenantId: o.tenantId, messageId, fromAddress: account.address, toAddresses: [{ email: lead.email, name: '' }], subject: 'Hello', bodyText: 'First email body', status: 'SENT', folder: 'SENT', sentAt: new Date('2026-12-03T14:00:00Z'), receivedAt: new Date('2026-12-03T14:00:00Z'), leadId: lead.id, mailboxOwnerUserId: o.userId },
    });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: enrollment.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', emailId: sent.id, metadata: { step: 1 }, createdAt: new Date('2026-12-03T14:00:00Z') } });
    const colleague = `boss-${tag}@acme-qa.com`;
    let minute = 0;
    /** A mail received in this tenant's inbox. `refs`: which headers name the AI email. */
    const receive = (from: string, bodyText: string, extra: Record<string, unknown> = {}) =>
      prisma.email.create({
        data: {
          tenantId: o.tenantId, mailboxOwnerUserId: o.userId, mailAccountId: account.id, fromAddress: from, threadId: messageId, toAddresses: [{ email: account.address, name: '' }],
          subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date(Date.parse('2026-12-05T10:00:00Z') + 60_000 * minute++), ...extra,
        },
      });
    /** The same through the real MIME parser and the real IMAP store. */
    const mime = async (from: string, headers: string[], body: string) => {
      const raw = [`From: ${from}`, `To: ${account.address}`, 'Subject: Re: Hello', `Message-ID: <in-${randomUUID()}@other.test>`, `Date: Sat, 05 Dec 2026 10:${String(minute++).padStart(2, '0')}:00 +0000`, ...headers, 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\r\n');
      await imapService._storeEmail(o.tenantId, o.userId, account.id, await simpleParser(raw), 'INBOX', { notifyIncoming: false });
    };
    const row = () => prisma.aiRepEnrollment.findUnique({ where: { id: enrollment.id } });
    const events = (type: string) => prisma.aiRepEvent.findMany({ where: { tenantId: o.tenantId, type }, orderBy: { createdAt: 'asc' } });
    const run = (at: Date = NOW) => processEnrollment(enrollment.id, at);
    const find = async (byThread = true) => findNewReplies(await row(), lead, { byThread });
    const dne = async () => (await prisma.emailSuppression.findMany({ where: { tenantId: o.tenantId } })).map((s: any) => s.email).sort();
    return { o, account, lead, enrollment, colleague, messageId, receive, mime, row, events, run, find, dne, sent };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** M3: nothing sent, booked, planned or learned, and a person has the lead. */
  async function aPersonHasIt(w: World) {
    expect(outbox).toEqual([]);
    expect(await prisma.aiRepMeeting.count({ where: { tenantId: w.o.tenantId } })).toBe(0);
    expect(await prisma.aiRepMessage.count({ where: { tenantId: w.o.tenantId, direction: 'OUTBOUND' } })).toBe(0);
    expect(await prisma.aiRepCall.count({ where: { tenantId: w.o.tenantId } })).toBe(0);
    for (const type of ['AUTO_REPLIED', 'MEETING_OFFERED', 'DECIDED', 'DETAILS_FOUND', 'CALL_STARTED']) expect(await w.events(type)).toHaveLength(0);
    const lead = await prisma.lead.findUnique({ where: { id: w.lead.id } });
    expect(lead).toMatchObject({ phone: w.lead.phone, mobileNo: w.lead.mobileNo, timezone: w.lead.timezone, country: w.lead.country });
    expect(await w.row()).toMatchObject({ status: 'WAITING_HUMAN', pendingDraft: null });
  }

  // ── T1 ──────────────────────────────────────────────────────────────────────
  it('T1: In-Reply-To alone matches (real parser), only with the switch on; the lead\'s own mail is read either way', async () => {
    const w = await world();
    await w.mime(w.colleague, [`In-Reply-To: ${w.messageId}`], 'From the colleague');
    await w.mime(w.lead.email, [], 'From the lead');
    expect((await w.find(false)).map((r: any) => [r.fromAddress, r.matchedBy])).toEqual([[w.lead.email, 'ADDRESS']]);
    expect((await w.find(true)).map((r: any) => [r.fromAddress, r.matchedBy])).toEqual([[w.colleague, 'THREAD'], [w.lead.email, 'ADDRESS']]);
  });

  it('T1: References alone matches (real parser), folded over several lines and in a single value', async () => {
    const w = await world();
    await w.mime(w.colleague, [`References: <root@x.test>\r\n ${w.messageId}\r\n <later@x.test>`], 'folded');
    await w.mime(`two-${w.colleague}`, [`References: ${w.messageId}`], 'single');
    await w.mime(`three-${w.colleague}`, ['References: <nothing@x.test>', 'In-Reply-To: <other@x.test>'], 'not ours');
    expect((await w.find()).map((r: any) => r.bodyText.trim())).toEqual(['folded', 'single']);
  });

  it('T1: switch off end to end: a colleague\'s reply changes nothing and no model is asked', async () => {
    const w = await world({ settings: { threadMatchEnabled: false } });
    await w.receive(w.colleague, 'STOPNOW');
    expect((await w.run()).outcome).toBe('not_due');
    expect(await w.row()).toMatchObject({ status: 'ACTIVE', lastInboundAt: null });
    expect(asked).toEqual([]);
    expect(await w.dne()).toEqual([]);
  });

  // ── T2 ──────────────────────────────────────────────────────────────────────
  it('T2: bounces, own users, own mailboxes and our own sending address are never matched', async () => {
    const w = await world();
    const teammate = await seedOwner(prisma);
    owners.push(teammate);
    await prisma.employee.updateMany({ where: { id: teammate.employeeId }, data: { tenantId: w.o.tenantId, roleId: (await prisma.role.findFirst({ where: { tenantId: w.o.tenantId } })).id } });
    for (const from of ['', 'MAILER-DAEMON@acme-qa.com', 'Postmaster@acme-qa.com', w.o.email.toUpperCase(), teammate.email, w.account.address.toUpperCase()]) await w.receive(from, 'STOPNOW');
    expect(await w.find()).toEqual([]);
    expect((await w.run()).outcome).toBe('not_due');
    expect(await w.dne()).toEqual([]);
    await prisma.employee.deleteMany({ where: { id: teammate.employeeId } });
  });

  it('T2: another lead being worked is not matched (ACTIVE, PENDING_APPROVAL, WAITING_HUMAN, PAUSED); a finished one is', async () => {
    const w = await world();
    const other = await prisma.lead.create({ data: { tenantId: w.o.tenantId, firstName: 'Omar', lastName: 'Other', email: w.colleague.toUpperCase() } });
    const e = await prisma.aiRepEnrollment.create({ data: { tenantId: w.o.tenantId, leadId: other.id, ownerUserId: w.o.userId, ownerEmployeeId: w.o.employeeId, status: 'ACTIVE', startedAt: STARTED } });
    await w.receive(w.colleague, 'hello');
    for (const status of ['ACTIVE', 'PENDING_APPROVAL', 'WAITING_HUMAN', 'PAUSED']) {
      await prisma.aiRepEnrollment.update({ where: { id: e.id }, data: { status } });
      expect([status, (await w.find()).length]).toEqual([status, 0]);
    }
    await prisma.aiRepEnrollment.update({ where: { id: e.id }, data: { status: 'STOPPED' } });
    expect(await w.find()).toHaveLength(1);
  });

  it('T2: the same message id in two businesses: a reply in one never touches the other', async () => {
    const id = `<shared-${randomUUID()}@zodo-qa.test>`;
    const a = await world({ messageId: id });
    const b = await world({ messageId: id });
    await a.receive(a.colleague, 'STOPNOW');
    expect(await b.find()).toEqual([]);
    expect((await b.run()).outcome).toBe('not_due');
    expect(await b.dne()).toEqual([]);
    expect((await a.run()).detail).toBe('unsubscribe');
    expect(await b.row()).toMatchObject({ status: 'ACTIVE', lastInboundAt: null });
    expect(await b.dne()).toEqual([]);
    expect(await a.dne()).toEqual([a.colleague, a.lead.email].sort());
  });

  it('forged and very long References: capped at 50 ids, a direct reply still matches, and hostile values are quick', async () => {
    const w = await world();
    const many = Array.from({ length: 20_000 }, (_, i) => `<f${i}@forged.test>`);
    many.splice(10_000, 0, w.messageId);
    const started = Date.now();
    await w.mime(w.colleague, [`References: ${many.join('\r\n ')}`, `In-Reply-To: ${w.messageId}`], 'long');
    expect(Date.now() - started).toBeLessThan(20_000);
    const stored = await prisma.email.findFirst({ where: { tenantId: w.o.tenantId, status: 'RECEIVED' } });
    expect(stored.referenceIds).toHaveLength(50);
    expect(await w.find()).toHaveLength(1);
    expect(referenceIdsOf(['<' + 'a'.repeat(5000) + '>', 7, null, '  '])).toEqual([]);
    const hostile = referenceIdsOf("<x'); DROP TABLE \"Email\";--> %_ <a@b>");
    expect(hostile.length).toBeGreaterThan(0);
    await w.receive(`h-${w.colleague}`, 'hostile', { threadId: '%', referenceIds: ['_', '%', '*'] });
    expect(await w.find()).toHaveLength(1);
  });

  // ── T3 ──────────────────────────────────────────────────────────────────────
  it('T3: "stop" from a colleague blocks both addresses and stops the plan, with offered times and booking on', async () => {
    const w = await world({ booking: true, offered: true });
    await w.receive(w.colleague, 'STOPNOW');
    expect((await w.run()).detail).toBe('unsubscribe');
    expect(await w.dne()).toEqual([w.colleague, w.lead.email].sort());
    expect(await w.row()).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT', pendingDraft: null });
    expect(outbox).toEqual([]);
    expect(await prisma.aiRepMeeting.count({ where: { tenantId: w.o.tenantId } })).toBe(0);
  });

  it('T3: report counts match a hand count (one lead reply, one colleague reply, a second business sees none)', async () => {
    const w = await world();
    const other = await world();
    await w.receive(w.lead.email, 'QUESTION price?');
    await w.run();
    await w.receive(w.colleague, 'QUESTION and yearly?', { receivedAt: new Date('2026-12-06T10:00:00Z') });
    await w.run(NEXT);
    const mine = await getResults(w.o.tenantId, { days: 30 }, new Date(Date.now() + 1000));
    expect(mine.threadMatch).toEqual({ enabled: true, emailReplies: 2, byThread: 1, leadsByThread: 1 });
    const theirs = await getResults(other.o.tenantId, { days: 30 }, new Date(Date.now() + 1000));
    expect(theirs.threadMatch).toEqual({ enabled: true, emailReplies: 0, byThread: 0, leadsByThread: 0 });
  });

  // ── M3 ──────────────────────────────────────────────────────────────────────
  it('M3: approve first, a colleague\'s question and then interest: no draft, nothing sent', async () => {
    for (const text of ['QUESTION price?', 'We are keen', 'MEET us']) {
      const w = await world({ settings: { mode: 'APPROVE_FIRST' }, booking: true });
      brain = { move: 'offer_meeting' };
      await w.receive(w.colleague, text);
      await w.run();
      await aPersonHasIt(w);
    }
  });

  it('M3: lead then colleague in one check: the lead is answered now, the colleague goes to a person at the next one', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'QUESTION price?');
    await w.receive(w.colleague, 'QUESTION and call me on +1 604 555 0142 in Vancouver');
    expect((await w.run()).detail).toBe('auto_replied');
    expect(outbox.map((m) => m.to)).toEqual([w.lead.email]);
    brain = { move: 'call', lead_phone: '+1 604 555 0142', lead_time_zone: 'America/Vancouver' };
    expect((await w.run(NEXT)).detail).toBe('handover');
    expect(outbox).toHaveLength(1);
    expect((await prisma.lead.findUnique({ where: { id: w.lead.id } })).phone).toBeNull();
    expect(await w.row()).toMatchObject({ status: 'WAITING_HUMAN', pendingDraft: null, nextActionType: 'EMAIL' });
  });

  it('M3: WhatsApp, SMS and calls on: a colleague\'s email sends nothing on any channel and starts no call', async () => {
    const w = await world({
      settings: { callsEnabled: true, voiceAgentId: 'agent-test', whatsappEnabled: true, smsEnabled: true, plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'CALL', day: 3 }, { channel: 'SMS', day: 5, purpose: 'FOLLOW_UP' }] },
      lead: { phone: '+14165550100', smsConsent: true, whatsappConsent: true },
      booking: true,
    });
    brain = { move: 'call', lead_phone: '+1 604 555 0142' };
    await w.receive(w.colleague, 'Please call me on +1 604 555 0142');
    expect((await w.run(new Date(DUE.getTime() + 3_600_000))).detail).toBe('interested');
    await aPersonHasIt(w);
    expect((await w.run(new Date(DUE.getTime() + 7_200_000))).outcome).toBe('waiting');
    await aPersonHasIt(w);
  });

  it('M3: a call the lead asked for is not placed once a colleague has written; a colleague\'s away message keeps it', async () => {
    const settings = { callsEnabled: true, voiceAgentId: 'agent-test', plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'CALL', day: 3 }] };
    for (const [text, status] of [['QUESTION price?', 'WAITING_HUMAN'], ['AWAY until Monday', 'ACTIVE']]) {
      const w = await world({ settings, lead: { phone: '+14165550100' }, enrollment: { nextActionType: 'CALL', nextActionAt: LATER } });
      await prisma.aiRepEvent.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'DECIDED', summary: 'will call', channel: 'CALL', metadata: { move: 'CALL', requested: true, callAt: LATER.toISOString(), position: 1 }, createdAt: new Date('2026-12-04T00:00:00Z') } });
      await w.receive(w.colleague, text);
      await w.run();
      expect(await w.row()).toMatchObject({ status, nextActionType: 'CALL' });
      expect(outbox).toEqual([]);
      if (status === 'WAITING_HUMAN') {
        expect((await w.run(new Date(LATER.getTime() + 60_000))).outcome).toBe('waiting');
        expect(await prisma.aiRepCall.count({ where: { tenantId: w.o.tenantId } })).toBe(0);
      }
    }
  });

  it('switch turned off between two checks: the held-back colleague reply is no longer read; a waiting answer still goes to the lead', async () => {
    const w = await world();
    holdUntil = LATER;
    await w.receive(w.lead.email, 'QUESTION price?');
    await w.receive(w.colleague, 'STOPNOW');
    expect((await w.run()).detail).toBe('answer_scheduled');
    await prisma.aiRepSettings.update({ where: { tenantId: w.o.tenantId }, data: { threadMatchEnabled: false } });
    holdUntil = null;
    expect((await w.run(LATER)).detail).toBe('answer');
    expect(outbox.map((m) => m.to)).toEqual([w.lead.email]);
    expect(await w.dne()).toEqual([]);
  });

  it('a colleague\'s "stop" held back behind a scheduled answer is handled before the answer goes out', async () => {
    const w = await world();
    holdUntil = LATER;
    await w.receive(w.lead.email, 'QUESTION price?');
    await w.receive(w.colleague, 'STOPNOW');
    expect((await w.run()).detail).toBe('answer_scheduled');
    holdUntil = null;
    expect((await w.run(LATER)).detail).toBe('unsubscribe');
    expect(outbox).toEqual([]);
    expect(await w.dne()).toEqual([w.colleague, w.lead.email].sort());
  });

  // ── Findings ────────────────────────────────────────────────────────────────
  it('P4-R7-BUG-1: a colleague\'s "stop" after the lead\'s reply in the same check is lost when the lead\'s reply ends the run (not interested)', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'NOTKEEN thanks');
    await w.receive(w.colleague, 'STOPNOW');
    await w.run();
    await w.run(NEXT); // the next check (the worker no longer picks a STOPPED row; a direct run returns "finished")
    expect(await w.dne()).toEqual([w.colleague, w.lead.email].sort());
  });

  it('P4-R7-BUG-1: the same when the lead picks a time: the colleague\'s message is never read, linked or notified', async () => {
    const w = await world({ booking: true, offered: true });
    await w.receive(w.lead.email, 'PICK 1');
    const theirs = await w.receive(w.colleague, 'QUESTION she has left the company, who is this?');
    expect((await w.run()).detail).toBe('meeting_booked');
    await w.run(NEXT);
    const linked = (await prisma.email.findUnique({ where: { id: theirs.id } })).leadId;
    const told = await prisma.notification.count({ where: { tenantId: w.o.tenantId, title: { contains: 'Someone else also wrote' } } });
    expect({ linked, told }).toEqual({ linked: w.lead.id, told: 1 });
  });

  it('P4-R7-BUG-2: a colleague\'s reply to the AI\'s meeting-times email is not matched', async () => {
    const w = await world({ booking: true });
    brain = { move: 'offer_meeting' };
    await w.receive(w.lead.email, 'MEET us next week');
    expect((await w.run()).detail).toBe('meeting_offered');
    const offer = outbox[0];
    expect(offer.to).toBe(w.lead.email);
    // The colleague was forwarded the offer and answers it: the headers name that email only.
    await w.mime(w.colleague, [`In-Reply-To: ${offer.messageId}`, `References: ${offer.messageId}`], 'STOPNOW');
    await prisma.email.updateMany({ where: { tenantId: w.o.tenantId, fromAddress: w.colleague }, data: { receivedAt: new Date('2026-12-09T15:05:00Z') } });
    expect((await w.find()).map((r: any) => r.fromAddress)).toEqual([w.colleague]);
  });

  it('P4-R7-BUG-3: the next AI email is written with the colleague\'s message shown to the writer as sent by the rep', async () => {
    const w = await world({ settings: { plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'EMAIL', day: 3 }] }, enrollment: { product: 'Zodo CRM' } });
    await w.receive(w.colleague, 'AWAY COLLEAGUE-WORDS until Monday');
    expect((await w.run()).detail).toBe('out_of_office_other');
    asked.length = 0;
    expect((await w.run(new Date(DUE.getTime() + 3_600_000))).outcome).toBe('sent');
    const prompt = asked.find((a) => a.name === 'email_draft')!.user;
    expect(prompt).toContain('First email body'); // the history is really there
    expect(prompt).not.toMatch(/Sent by the rep on [^\n]*\nSubject: [^\n]*\nAWAY COLLEAGUE-WORDS/);
  });

  it('P4-R7-BUG-4: 20 newer colleague messages in one check push the lead\'s own "stop" out of the list', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'STOPNOW');
    for (let i = 0; i < 20; i++) await w.receive(w.colleague, `AWAY auto ${i}`);
    await w.run();
    await w.run(NEXT);
    expect(await w.dne()).toContain(w.lead.email);
  });
});
