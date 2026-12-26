/**
 * AI Sales Rep, from lead to client: research, details, the step after a call, the agreement, the client, the message after
 * the meeting and feedback, with the real engine, guards and client conversion. The model, the lead's website and the
 * mailbox are stubs. Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-rep/messaging/messaging-notify', () => ({ adminUserIds: jest.fn().mockResolvedValue([]), notifyTenantAdmins: jest.fn() }));
const mailboxTenants = new Map<string, string>();
jest.mock('../../src/modules/emails/mailbox.repository', () => ({
  mailboxRepository: { getRuntimeConfig: async (userId: string) => (mailboxTenants.has(userId) ? { tenantId: mailboxTenants.get(userId), smtp: { host: 'smtp.local', user: 'qa', pass: 'qa' } } : null) },
}));
const sentEmails: any[] = [];
jest.mock('../../src/modules/emails/emails.service', () => ({
  emailsService: { sendEmail: jest.fn(async (_t: string, _u: string, data: any) => { sentEmails.push(data); return { id: `em-${sentEmails.length}` }; }) },
}));
// The model: one answer per kind of question. A question with no answer set is a failed call.
let answers: Record<string, any> = {};
const asked: any[] = [];
jest.mock('../../src/modules/ai-agent/llm-json', () => ({
  askJson: jest.fn(async (_t: string, q: any) => {
    asked.push(q);
    const a = answers[q.name];
    return { content: a === undefined ? null : JSON.stringify(typeof a === 'function' ? a(q) : a), refused: false };
  }),
}));
let site: Record<string, string> = {};
const fetched: string[] = [];
jest.mock('../../src/modules/ai-agent/lead-finder/safe-fetch', () => ({
  ...jest.requireActual('../../src/modules/ai-agent/lead-finder/safe-fetch'),
  safeGet: jest.fn(async (raw: string) => {
    fetched.push(raw);
    const url = new URL(raw);
    if (!(url.pathname in site)) throw new Error('not reachable');
    return { url, status: 200, text: site[url.pathname], type: 'text/html' };
  }),
  robotsAllows: jest.fn(async (_o: URL, paths: string[]) => Object.fromEntries(paths.map((p) => [p, true]))),
}));

const calls: any[] = [];
jest.mock('../../src/modules/ai-rep/voice/voice-connection', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/voice/voice-connection'),
  getVoiceClient: async () => ({ startCall: async (r: any) => { calls.push(r); return { callId: `call-${r.idempotencyKey}` }; }, cancelCall: async () => undefined }),
}));

const texts: string[] = [];
jest.mock('../../src/modules/ai-rep/messaging/messaging-send', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/messaging/messaging-send'),
  sendGuarded: jest.fn(async (p: any) => { texts.push(p.body); return { status: 'sent', message: { id: 'm' } }; }),
}));

jest.useFakeTimers({ now: new Date('2026-12-09T15:00:00Z'), advanceTimers: true, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
afterAll(() => { jest.useRealTimers(); });

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep: from lead to client', () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { applyCallResult } = require('../../src/modules/ai-rep/ai-rep.call-results');
  const { sweepFeedback } = require('../../src/modules/ai-rep/ai-rep.feedback');
  const { sweepWon } = require('../../src/modules/ai-rep/ai-rep.convert');
  const avail = require('../../src/modules/ai-rep/booking/availability');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const NOW = new Date('2026-12-09T15:00:00Z'); // Wednesday 10:00 in Toronto
  const DAY = 86_400_000;
  const owners: SeededOwner[] = [];
  let n = 0;

  beforeEach(() => {
    calls.length = 0; sentEmails.length = 0; texts.length = 0; asked.length = 0; fetched.length = 0; site = {}; answers = {};
  });
  afterAll(async () => {
    const ids = owners.map((o) => o.tenantId);
    for (const t of ['email', 'salesCall', 'quote', 'deal', 'project', 'contact', 'client']) await prisma[t]?.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => undefined);
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });

  async function seed(o: { settings?: any; lead?: any; enrollment?: any; booking?: boolean } = {}) {
    const owner = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(owner);
    n++;
    mailboxTenants.set(owner.userId, owner.tenantId);
    await prisma.aiRepSettings.create({
      data: { tenantId: owner.tenantId, enabled: true, mode: 'AUTOPILOT', quietStart: '09:00', quietEnd: '19:00', sendDays: [0, 1, 2, 3, 4, 5, 6], maxPerLeadPerDay: 10, bookingEnabled: Boolean(o.booking), knowledge: { pitch: 'We build booking software for clinics', callToAction: 'a call', products: [{ name: 'Zodo', description: 'online booking' }] }, ...(o.settings ?? {}) },
    });
    if (o.booking) await avail.updateAvailability(owner.tenantId, owner.userId, { enabled: true, bufferMinutes: 0 });
    const lead = await prisma.lead.create({ data: { tenantId: owner.tenantId, firstName: 'Priya', lastName: 'Shah', companyName: `Shah Dental ${n}`, email: `priya${n}@shah-dental-qa.com`, phone: `+1647558${String(2000 + n)}`, country: 'Canada', timezone: 'America/Toronto', status: 'CONTACTED', ...(o.lead ?? {}) } });
    const enrollment = await prisma.aiRepEnrollment.create({
      data: { tenantId: owner.tenantId, leadId: lead.id, ownerUserId: owner.userId, ownerEmployeeId: owner.employeeId, status: 'ACTIVE', startedAt: new Date('2026-12-01T00:00:00Z'), nextActionAt: new Date('2026-12-20T00:00:00Z'), nextActionType: 'EMAIL', step: 1, ...(o.enrollment ?? {}) },
    });
    return { owner, lead, enrollment };
  }
  type World = Awaited<ReturnType<typeof seed>>;
  const reply = (w: World, bodyText: string, at = new Date(NOW.getTime() - 60 * 60_000)) =>
    prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: w.lead.email, toAddresses: [{ email: w.owner.email, name: '' }], subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: at } });
  const run = (w: World, at = NOW) => processEnrollment(w.enrollment.id, at);
  const enr = (w: World) => prisma.aiRepEnrollment.findUniqueOrThrow({ where: { id: w.enrollment.id } });
  const leadOf = (w: World) => prisma.lead.findUniqueOrThrow({ where: { id: w.lead.id } });
  const events = (w: World, type: string) => prisma.aiRepEvent.findMany({ where: { tenantId: w.owner.tenantId, type } });
  const clients = (w: World) => prisma.client.count({ where: { tenantId: w.owner.tenantId } });
  const move = (over: any) => ({ what_they_want: 'x', thinking: 'read it', move: 'reply', follow_up_days: 7, message: '', facts_supported: true, call_at: '', cancel_call: false, lead_phone: '', lead_time_zone: '', agreed_words: '', lead_details: [], ...over });
  const heardAs = (category: string) => { answers.ai_rep_reply = { category, summary: 'x', answer: null, confident: true, return_date: null }; };
  /** Answers the reading and the thinking whatever their exact names are. */
  const brain = (category: string, over: any) => {
    heardAs(category);
    answers = new Proxy(answers, {
      get: (t: any, k: string) => (k in t ? t[k] : /next/.test(k) ? move(over) : /reply|classif/.test(k) ? t.ai_rep_reply : undefined),
    });
  };

  const RESEARCH = {
    summary: 'A family dental clinic in Toronto.', industry: 'Dental clinic',
    facts: [
      { fact: 'Patients book by phone only', page: 1, words: 'call us to book your visit' },
      { fact: 'They won an award', page: 1, words: 'award winning clinic of the year' },
    ],
    guesses: ['Missed calls may cost them bookings'], opener: 'I saw patients book by phone.', points: ['Online booking saves phone time'], questions: ['How many calls do you miss?'],
  };
  const HOME = '<html><title>Shah Dental</title><body><a href="/about">About</a> Please call us to book your visit.</body></html>';

  describe('research (G1, G2, G5, G6)', () => {
    const start = { enrollment: { step: 0, nextActionAt: NOW } };

    it('reads the website, keeps only proven facts and fills the industry before the first email', async () => {
      site = { '/': HOME, '/about': `<body>${'We are a family clinic with four dentists. '.repeat(4)}</body>` };
      answers = { ai_rep_research: RESEARCH };
      const w = await seed({ ...start, settings: { researchEnabled: true } });
      await run(w);
      const research = (await enr(w)).research as any;
      expect(research.status).toBe('DONE');
      expect(research.pages).toHaveLength(2);
      expect(research.facts.map((f: any) => f.fact)).toEqual(['Patients book by phone only']); // the award is not on the page
      expect((await leadOf(w)).industry).toBe('Dental clinic');
      expect(await events(w, 'RESEARCHED')).toHaveLength(1);
      expect(asked.some((q) => q.name !== 'ai_rep_research' && String(q.user).includes('Patients book by phone only'))).toBe(true);
    });

    it('a website that cannot be read never holds the contact back', async () => {
      answers = { ai_rep_research: RESEARCH };
      const w = await seed({ ...start, settings: { researchEnabled: true } });
      await run(w);
      const research = (await enr(w)).research as any;
      expect(research).toMatchObject({ status: 'NOT_READ', facts: [], summary: '' });
      expect(asked.some((q) => q.name !== 'ai_rep_research')).toBe(true); // went on to the email
    });

    it('an email with an offer the business never made goes to a person, not to the lead', async () => {
      const w = await seed({ settings: { researchEnabled: true }, lead: { website: 'https://shah-dental-qa.com' }, ...start });
      site = { '/': HOME };
      answers.ai_rep_research = RESEARCH;
      process.env.ANTHROPIC_API_KEY = 'not-a-key'; // the writer is a stub: only "is a key set" is read
      try {
        answers.email_draft = { subject: 'An idea', body: 'Hi Priya, you get 50% off this week.' };
        await run(w);
        expect(sentEmails).toHaveLength(0);
        expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN' });
        const ok = await seed({ settings: { researchEnabled: true }, lead: { website: 'https://shah-dental-qa.com' }, ...start });
        answers.email_draft = { subject: 'An idea', body: 'Hi Priya, how do patients book with you today?' };
        await run(ok);
        expect(sentEmails).toHaveLength(1);
      } finally {
        delete process.env.ANTHROPIC_API_KEY;
      }
    });

    it('switched off: no page is opened and nothing is asked', async () => {
      const w = await seed(start);
      await run(w);
      expect(fetched).toHaveLength(0);
      expect(asked.some((q) => q.name === 'ai_rep_research')).toBe(false);
      expect((await enr(w)).research).toBeNull();
    });
  });

  describe('details from the lead (G32-G34)', () => {
    it('fills empty fields with what they wrote, and nothing else', async () => {
      const w = await seed({ settings: { researchEnabled: true }, lead: { lastName: '', companyName: null } });
      await reply(w, 'I am Priya Shah from Shah Dental. We are 12 people and use paper today.');
      brain('question', {
        message: 'Thank you. How many bookings do you take a week?',
        lead_details: [
          { field: 'lastName', value: 'Shah', words: 'I am Priya Shah' },
          { field: 'companyName', value: 'Shah Dental', words: 'from Shah Dental' },
          { field: 'numberOfUsers', value: '12', words: 'We are 12 people' },
          { field: 'currentSolution', value: 'Paper', words: 'use paper today' },
          { field: 'city', value: 'Toronto', words: 'from Shah Dental' },
          { field: 'budgetRange', value: '5000', words: 'our budget is 5000' },
        ],
      });
      await run(w);
      expect(await leadOf(w)).toMatchObject({ lastName: 'Shah', companyName: 'Shah Dental', numberOfUsers: 12, currentSolution: 'Paper', city: null, budgetRange: null });
      expect(sentEmails).toHaveLength(1);
    });

    it('a stray word is not proof of a detail', async () => {
      const w = await seed({ settings: { researchEnabled: true } });
      await reply(w, 'We need it soon, we are a small team.');
      brain('interested', { message: 'Happy to help.', lead_details: [{ field: 'budgetRange', value: '$10,000', words: 'we' }, { field: 'budgetRange', value: '$10,000', words: 'We need it soon' }, { field: 'purchaseTimeline', value: 'Soon', words: 'need it soon' }] });
      await run(w);
      expect(await leadOf(w)).toMatchObject({ budgetRange: null, purchaseTimeline: 'Soon' });
    });

    it('never replaces what is there', async () => {
      const w = await seed({ settings: { researchEnabled: true } });
      await reply(w, 'We are Other Company now.');
      brain('question', { message: 'Thanks for telling me.', lead_details: [{ field: 'companyName', value: 'Other Company', words: 'We are Other Company' }] });
      await run(w);
      expect((await leadOf(w)).companyName).toBe(w.lead.companyName);
    });
  });

  describe('a written yes (G38-G44)', () => {
    const yes = { move: 'close', message: 'Thank you, we will be in touch about the start.', agreed_words: 'yes, let us go ahead' };

    it('AUTO: thanks them, makes one client, ends the run and tells the owner', async () => {
      const w = await seed({ settings: { convertMode: 'AUTO' } });
      await reply(w, 'Yes, let us go ahead!');
      brain('interested', yes);
      expect(await run(w)).toMatchObject({ detail: 'converted' });
      expect(await clients(w)).toBe(1);
      expect(await leadOf(w)).toMatchObject({ converted: true, status: 'WON' });
      expect(await enr(w)).toMatchObject({ status: 'COMPLETED', outcome: 'CONVERTED' });
      expect(sentEmails).toHaveLength(1);
      expect(await events(w, 'CONVERTED')).toHaveLength(1);
      await run(w);
      expect(await clients(w)).toBe(1);
      expect(sentEmails).toHaveLength(1);
    });

    it.each([['yes, let us go ahead', 'converted', 1], ['sounds nice', 'handover', 0]])('by text message, "%s": %s', async (said, detail, made) => {
      const w = await seed({ settings: { convertMode: 'AUTO', smsEnabled: true } });
      await prisma.aiRepMessage.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, channel: 'SMS', direction: 'INBOUND', status: 'RECEIVED', body: said, fromNumber: w.lead.phone, toNumber: '+14165550100', idempotencyKey: `in-${w.enrollment.id}`, createdAt: new Date(NOW.getTime() - 30 * 60_000) } });
      brain('interested', yes);
      answers.ai_rep_message_reply = { category: 'interested', summary: 'x', answer: null, confident: true, stopAll: false };
      expect((await run(w)).detail).toBe(detail);
      expect(await clients(w)).toBe(made);
      expect(texts).toHaveLength(made);
      expect(sentEmails).toHaveLength(0);
    });

    it('a yes written while meeting times are open is a yes, not a wish for other times', async () => {
      const w = await seed({ booking: true, settings: { convertMode: 'AUTO' }, enrollment: { offeredSlots: [{ startsAt: '2026-12-11T15:00:00.000Z' }], bookingAttempts: 1 } });
      await reply(w, 'Yes, let us go ahead!');
      brain('interested', yes);
      answers.ai_rep_slot_choice = { choice: 0 };
      expect(await run(w)).toMatchObject({ detail: 'converted' });
      expect(await clients(w)).toBe(1);
    });

    it('none of the offered times suits: other times are offered, as before', async () => {
      const w = await seed({ booking: true, settings: { convertMode: 'AUTO' }, enrollment: { offeredSlots: [{ startsAt: '2026-12-11T15:00:00.000Z' }], bookingAttempts: 1 } });
      await reply(w, 'None of these suit me, do you have others?');
      brain('meeting_request', { move: 'offer_meeting' });
      answers.ai_rep_slot_choice = { choice: 0 };
      expect(await run(w)).toMatchObject({ detail: 'meeting_offered' });
      expect(await clients(w)).toBe(0);
    });

    it('with research off, the full name they were asked for is still saved and used', async () => {
      const w = await seed({ settings: { convertMode: 'AUTO' }, lead: { firstName: 'Shah Dental', lastName: '', companyName: 'Shah Dental' } });
      await reply(w, 'Yes, let us go ahead!');
      brain('interested', yes);
      await run(w);
      expect(await clients(w)).toBe(0);
      const at = new Date(NOW.getTime() + DAY);
      await reply(w, 'Priya Shah', new Date(at.getTime() - 60 * 60_000));
      brain('other', { move: 'close', message: 'Thank you.', lead_details: [{ field: 'firstName', value: 'Priya', words: 'Priya Shah' }, { field: 'lastName', value: 'Shah', words: 'Priya Shah' }] });
      await run(w, at);
      expect(await clients(w)).toBe(1);
      expect(await leadOf(w)).toMatchObject({ firstName: 'Priya', lastName: 'Shah' });
    });

    it('ASK: no client, the owner gets the lead with the exact words', async () => {
      const w = await seed({ settings: { convertMode: 'ASK' } });
      await reply(w, 'Yes, let us go ahead!');
      brain('interested', yes);
      await run(w);
      expect(await clients(w)).toBe(0);
      expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN', outcome: 'INTERESTED' });
      expect((await events(w, 'AGREED'))[0].summary).toContain('yes, let us go ahead');
    });

    it('a yes that is not in their words, or only in our quoted email, is not a yes', async () => {
      for (const text of ['Sounds nice, tell me more.', 'Hm.\n\nOn Tue, Dec 8, 2026 at 9:00 AM Sam wrote:\n> Just reply: yes, let us go ahead']) {
        const w = await seed({ settings: { convertMode: 'AUTO' } });
        await reply(w, text);
        brain('interested', yes);
        await run(w);
        expect(await clients(w)).toBe(0);
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
      }
    });

    it('OFF: the move does not exist for the model', async () => {
      const w = await seed();
      await reply(w, 'Yes, let us go ahead!');
      brain('interested', yes);
      await run(w);
      const next = asked.find((q) => /next/.test(q.name));
      expect(JSON.stringify(next.schema)).not.toContain('close');
      expect(JSON.stringify(next.schema)).not.toContain('agreed_words');
      expect(await clients(w)).toBe(0);
    });

    it('asks once for a missing name, then makes the client from the answer', async () => {
      const w = await seed({ settings: { convertMode: 'AUTO', researchEnabled: true }, lead: { lastName: '' } });
      await reply(w, 'Yes, let us go ahead!');
      brain('interested', yes);
      await run(w);
      expect(await clients(w)).toBe(0);
      expect(sentEmails[0].bodyText).toContain('your full name');
      expect((await enr(w)).status).toBe('ACTIVE');
      const later = new Date(NOW.getTime() + 2 * 60 * 60_000);
      await reply(w, 'It is Priya Shah.', new Date(later.getTime() - 30 * 60_000));
      brain('other', { ...yes, agreed_words: '', lead_details: [{ field: 'lastName', value: 'Shah', words: 'Priya Shah' }] });
      expect(await run(w, later)).toMatchObject({ detail: 'converted' });
      expect(await clients(w)).toBe(1);
    });

    it('an accepted quote makes the client once; a viewed one does not', async () => {
      const w = await seed({ settings: { convertMode: 'AUTO' } });
      const base = { tenantId: w.owner.tenantId, leadId: w.lead.id, subtotal: 100, total: 100, validUntil: new Date(NOW.getTime() + 30 * DAY) };
      const quote = await prisma.quote.create({ data: { ...base, quoteNumber: `Q-${randomUUID().slice(0, 8)}`, status: 'VIEWED' } as any });
      await sweepWon(NOW);
      expect(await clients(w)).toBe(0);
      await prisma.quote.update({ where: { id: quote.id }, data: { status: 'ACCEPTED' } });
      await sweepWon(NOW);
      await sweepWon(NOW);
      expect(await clients(w)).toBe(1);
      expect((await enr(w)).outcome).toBe('CONVERTED');
      expect(await events(w, 'CONVERTED')).toHaveLength(1);
    });
  });

  describe('proof on a document (QA 4, 6, 7)', () => {
    const accepted = (w: World, over: any = {}) => prisma.quote.create({ data: { tenantId: w.owner.tenantId, leadId: w.lead.id, subtotal: 100, total: 100, validUntil: new Date(NOW.getTime() + 30 * DAY), quoteNumber: `Q-${randomUUID().slice(0, 8)}`, status: 'ACCEPTED', ...over } as any });

    it('a quote that already has a client never makes a second one: the owner is asked', async () => {
      const w = await seed({ settings: { convertMode: 'AUTO' } });
      const client = await prisma.client.create({ data: { tenantId: w.owner.tenantId, clientName: 'Another Name Inc', primaryEmail: 'office@another-name-qa.com', primaryPhone: '+14165550111' } as any });
      await accepted(w, { clientId: client.id });
      await sweepWon(NOW);
      expect(await clients(w)).toBe(1);
      expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN' });
    });

    it('leaves a lead alone that a person took over or stopped', async () => {
      for (const over of [{ outcome: 'TAKEN_OVER', stopReason: 'A person took over this lead' }, { stopReason: 'Stopped by a user' }]) {
        const w = await seed({ settings: { convertMode: 'AUTO' }, enrollment: { status: 'STOPPED', nextActionAt: null, ...over } });
        await accepted(w);
        await sweepWon(NOW);
        expect(await clients(w)).toBe(0);
        expect((await enr(w)).status).toBe('STOPPED');
      }
    });

    it('work cut off by a restart is done later, once', async () => {
      const w = await seed({ settings: { convertMode: 'AUTO' } });
      const quote = await accepted(w);
      const at = new Date(NOW.getTime() - 60_000);
      await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { closing: { source: 'QUOTE', evidence: quote.quoteNumber, at: at.toISOString() } } });
      await sweepWon(NOW);
      expect(await clients(w)).toBe(0); // another process may still be at it
      await sweepWon(new Date(NOW.getTime() + 15 * 60_000));
      expect(await clients(w)).toBe(1);
      expect(await events(w, 'CONVERTED')).toHaveLength(1);
    });
  });

  describe('consent to AI calls and the sender address (G12, G22)', () => {
    const guard = (over: any) => ({ enabled: true, paused: false, callsEnabled: true, callStart: '09:00', callEnd: '18:00', callDays: [1, 2, 3, 4, 5], maxCallAttempts: 3, maxCallsPerDay: 50, voiceAgentId: 'agent', requireCallConsent: true, ...over });

    it('without consent the call step is skipped; a call they asked for, or recorded consent, gets past that rule', async () => {
      const { checkCall } = require('../../src/modules/ai-rep/ai-rep.guard');
      const w = await seed();
      await prisma.aiRepVoiceConnection.create({ data: { tenantId: w.owner.tenantId, baseUrl: 'https://voice.qa.invalid', apiKeyEncrypted: 'x', webhookSecretEncrypted: 'x' } });
      const reason = async (settings: any, lead: any) => ((await checkCall(guard(settings), w.enrollment, { ...w.lead, ...lead }, NOW)) as any).reason ?? '';
      expect(await reason({}, {})).toContain('No consent to AI calls');
      for (const r of [await reason({ askedByLead: true }, {}), await reason({}, { callConsent: true }), await reason({ requireCallConsent: false }, {})]) expect(r).toBe('');
    });

    it('the business address stands under the email', async () => {
      const w = await seed({ settings: { senderAddress: '12 King Street, Toronto' } });
      await reply(w, 'How does it work?');
      brain('question', { message: 'Patients book online.' });
      await run(w);
      expect(sentEmails[0].bodyText).toContain('12 King Street, Toronto');
      expect(sentEmails[0].bodyHtml).toContain('12 King Street, Toronto');
    });
  });

  describe('the first day: an email and a call', () => {
    const { DEFAULT_PLAN } = require('../../src/modules/ai-rep/ai-rep.plan');
    const first = async (settings: any = {}, lead: any = {}) => {
      const w = await seed({ settings: { plan: DEFAULT_PLAN, callsEnabled: true, voiceAgentId: 'agent', callStart: '09:00', callEnd: '18:00', callDays: [1, 2, 3, 4, 5], ...settings }, lead: { status: 'NEW', ...lead }, enrollment: { step: 0, startedAt: NOW, nextActionAt: NOW } });
      await prisma.aiRepVoiceConnection.create({ data: { tenantId: w.owner.tenantId, baseUrl: 'https://voice.qa.example', apiKeyEncrypted: 'x', webhookSecretEncrypted: 'x' } as any });
      answers.email_draft = { subject: 'Hello', body: 'Hi Priya, how do patients book with you today?' };
      process.env.ANTHROPIC_API_KEY = 'not-a-key'; // the writer is a stub
      try {
        await run(w);
        await run(w, new Date(NOW.getTime() + 60_000));
      } finally {
        delete process.env.ANTHROPIC_API_KEY;
      }
      return w;
    };

    it.each([['a cold lead', {}], ['a lead from a form', { leadSourceUTM: 'web form' }]])('%s gets both on the same day, with no recorded consent', async (_name, lead) => {
      await first({}, lead);
      expect(sentEmails).toHaveLength(1);
      expect(calls).toHaveLength(1);
    });

    it('the first-day call is not put off by the thinking step', async () => {
      answers.ai_rep_next_contact = (q: any) => (String(q.user).includes('Planned next: CALL') ? { move: 'WAIT', wait_days: 5, thinking: 'too soon', focus: '' } : { move: 'EMAIL', wait_days: 0, thinking: 'start', focus: '' });
      await first();
      expect(calls).toHaveLength(1);
    });

    it('a personal address that may not be emailed: the lead is still phoned', async () => {
      const w = await first({ allowPersonalEmails: false }, { email: `priya.qa.${n}@gmail.com` });
      expect(sentEmails).toHaveLength(0);
      expect(calls).toHaveLength(1);
      expect((await events(w, 'SKIPPED'))[0].summary).toContain('personal address');
    });

    it("above the day's AI allowance nothing planned goes out, and it goes on the next day", async () => {
      const { recordUsage } = require('../../src/modules/ai-agent/agent-limits');
      process.env.AI_REP_DAILY_TOKENS = '1000';
      try {
        const w = await seed({ settings: { plan: DEFAULT_PLAN }, lead: { status: 'NEW' }, enrollment: { step: 0, startedAt: NOW, nextActionAt: NOW } });
        await recordUsage('tokens', w.owner.tenantId, 1000);
        await run(w);
        expect(sentEmails).toHaveLength(0);
        const row = await prisma.aiRepEnrollment.findUniqueOrThrow({ where: { id: w.enrollment.id } });
        expect(row.status).toBe('ACTIVE');
        expect(row.nextActionAt.toISOString().slice(0, 10)).toBe(new Date(NOW.getTime() + 86_400_000).toISOString().slice(0, 10));
        expect((await events(w, 'RESCHEDULED'))[0].summary).toContain('AI allowance');
      } finally {
        delete process.env.AI_REP_DAILY_TOKENS;
      }
    });

    it('a call the lead asked for is made even when the allowance is used up', async () => {
      const { recordUsage } = require('../../src/modules/ai-agent/agent-limits');
      process.env.AI_REP_DAILY_TOKENS = '1000';
      try {
        const w = await seed({
          settings: { plan: DEFAULT_PLAN, callsEnabled: true, voiceAgentId: 'agent', callStart: '09:00', callEnd: '18:00', callDays: [1, 2, 3, 4, 5] },
          enrollment: { step: 1, planStep: 2, startedAt: new Date(NOW.getTime() - 86_400_000), nextActionAt: NOW, nextActionType: 'CALL' },
        });
        await prisma.aiRepVoiceConnection.create({ data: { tenantId: w.owner.tenantId, baseUrl: 'https://voice.qa.example', apiKeyEncrypted: 'x', webhookSecretEncrypted: 'x' } as any });
        await prisma.aiRepEvent.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'DECIDED', channel: 'CALL', summary: 'They asked for a call', metadata: { requested: true, callAt: NOW.toISOString() }, createdAt: new Date(NOW.getTime() - 60_000) } as any });
        await recordUsage('tokens', w.owner.tenantId, 1000);
        await run(w);
        expect(calls).toHaveLength(1);
      } finally {
        delete process.env.AI_REP_DAILY_TOKENS;
      }
    });

    it('with the address switch on, the email waits until the address is filled in', async () => {
      const w = await first({ requireSenderAddress: true, senderAddress: null });
      expect(sentEmails).toHaveLength(0);
      const waiting = await prisma.aiRepEnrollment.findFirst({ where: { id: w.enrollment.id, tenantId: w.owner.tenantId } });
      expect(waiting).toMatchObject({ status: 'ACTIVE', step: 0 });
      expect(waiting!.nextActionAt!.getTime()).toBeGreaterThan(NOW.getTime());
      const ok = await first({ requireSenderAddress: true, senderAddress: '12 King Street' });
      expect(sentEmails).toHaveLength(1);
      expect(JSON.stringify(sentEmails)).toContain('12 King Street');
      expect(ok.enrollment.id).not.toBe(w.enrollment.id);
    });

    it('the recording switch cannot be turned on before the calling server knows it', () => {
      const { settingsUpdateSchema } = require('../../src/modules/ai-rep/ai-rep.settings');
      expect(settingsUpdateSchema.safeParse({ announceRecording: true }).success).toBe(false);
      expect(settingsUpdateSchema.safeParse({ announceRecording: false }).success).toBe(true);
    });

    it('with the consent switch on, only the email goes out', async () => {
      const w = await first({ requireCallConsent: true });
      expect(sentEmails).toHaveLength(1);
      expect(calls).toHaveLength(0);
      expect((await events(w, 'SKIPPED'))[0].summary).toContain('consent');
    });

    it('a number on the do-not-call list, or a lead marked do not contact, is never phoned', async () => {
      const w = await first({}, { doNotContact: true });
      expect(calls).toHaveLength(0);
      expect(sentEmails).toHaveLength(0);
      const phone = '+16475559999';
      const s = await seed({ settings: { plan: DEFAULT_PLAN, callsEnabled: true, voiceAgentId: 'agent' }, lead: { phone }, enrollment: { step: 1, planStep: 1, nextActionType: 'CALL', nextActionAt: NOW } });
      await prisma.aiRepSuppression.create({ data: { tenantId: s.owner.tenantId, channel: 'PHONE', value: phone, reason: 'DO_NOT_CALL', source: 'qa' } as any });
      await prisma.aiRepVoiceConnection.create({ data: { tenantId: s.owner.tenantId, baseUrl: 'https://voice.qa.example', apiKeyEncrypted: 'x', webhookSecretEncrypted: 'x' } as any });
      await run(s);
      expect(calls).toHaveLength(0);
      expect(w).toBeTruthy();
    });
  });

  describe('after a call (G17, G18)', () => {
    async function called(w: World, salesOutcome = 'INTERESTED') {
      const call = await prisma.aiRepCall.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, idempotencyKey: randomUUID(), platformCallId: randomUUID(), toNumber: w.lead.phone, status: 'DIALING', startedAt: new Date(NOW.getTime() - 10 * 60_000) } });
      const result = { status: 'COMPLETED', salesOutcome, summary: 'She likes online booking and wants the price by email.', transcript: [{ speaker: 'agent', text: 'Hello' }, { speaker: 'lead', text: 'Please send me how it works' }], durationSeconds: 90, endedAt: NOW.toISOString() };
      return { call, result };
    }
    const apply = async (w: World, outcome?: string) => {
      const { call, result } = await called(w, outcome);
      await applyCallResult(w.owner.tenantId, call.id, result, NOW);
    };

    it('on: the AI writes the next email itself and keeps the lead', async () => {
      const w = await seed({ settings: { callsEnabled: true, continueAfterCallEnabled: true, convertMode: 'AUTO' }, enrollment: { nextActionType: 'CALL' } });
      await apply(w);
      expect(await enr(w)).toMatchObject({ status: 'ACTIVE', nextActionType: 'AFTER_CALL' });
      brain('interested', { message: 'Thank you for the call. Zodo lets patients book online.' });
      await run(w);
      expect(sentEmails).toHaveLength(1);
      const next = asked.find((q) => /next/.test(q.name));
      expect(next.user).toContain('Please send me how it works');
      expect(JSON.stringify(next.schema)).not.toContain('agreed_words'); // a spoken yes never makes a client
      const row = await enr(w);
      expect(row.status).toBe('ACTIVE');
      expect(row.nextActionType).not.toBe('AFTER_CALL');
      await run(w);
      expect(sentEmails).toHaveLength(1);
    });

    it('on, but the AI cannot decide: a person gets it', async () => {
      const w = await seed({ settings: { callsEnabled: true, continueAfterCallEnabled: true }, enrollment: { nextActionType: 'CALL' } });
      await apply(w);
      await run(w);
      expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN', outcome: 'INTERESTED' });
    });

    it('off: handed over as before', async () => {
      const w = await seed({ settings: { callsEnabled: true }, enrollment: { nextActionType: 'CALL' } });
      await apply(w);
      expect((await enr(w)).status).toBe('WAITING_HUMAN');
      expect(sentEmails).toHaveLength(0);
    });

    it('a meeting asked for on the phone is offered by email', async () => {
      const w = await seed({ booking: true, settings: { callsEnabled: true, continueAfterCallEnabled: true }, enrollment: { nextActionType: 'CALL' } });
      await apply(w, 'MEETING_REQUESTED');
      brain('meeting_request', { move: 'offer_meeting' });
      await run(w);
      expect(await events(w, 'MEETING_OFFERED')).toHaveLength(1);
      expect(sentEmails).toHaveLength(1);
      expect((await enr(w)).status).toBe('ACTIVE');
    });
  });

  describe('after the meeting, and feedback (G35-G37)', () => {
    const tick = async (at: Date) => { await sweepFeedback(at); };

    it('asks how the meeting went once, then gives the lead to the owner when nothing comes back', async () => {
      const w = await seed({ settings: { feedbackEnabled: true }, enrollment: { status: 'COMPLETED', outcome: 'MEETING_BOOKED', endedAt: new Date(NOW.getTime() - 5 * DAY), nextActionAt: null } });
      await prisma.aiRepMeeting.create({ data: { tenantId: w.owner.tenantId, leadId: w.lead.id, enrollmentId: w.enrollment.id, ownerUserId: w.owner.userId, status: 'BOOKED', startsAt: new Date(NOW.getTime() - 25 * 3_600_000), endsAt: new Date(NOW.getTime() - 24 * 3_600_000), guestTimezone: 'America/Toronto', guestName: 'Priya Shah', source: 'EMAIL', manageToken: randomUUID() } });
      await tick(NOW);
      await run(w);
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0].bodyText).toContain('How was it for you');
      await tick(NOW);
      const row = await enr(w);
      expect(row).toMatchObject({ status: 'ACTIVE', nextActionType: 'MEETING_WAIT' });
      expect(row.nextActionAt.getTime()).toBeGreaterThan(NOW.getTime() + DAY);
      await run(w, new Date(row.nextActionAt.getTime() + 15 * 60_000));
      expect(sentEmails).toHaveLength(1);
      expect((await enr(w)).status).toBe('COMPLETED');
    });

    it('asks a lost lead once, and keeps the answer without answering back', async () => {
      const w = await seed({ settings: { feedbackEnabled: true }, enrollment: { status: 'COMPLETED', outcome: 'NOT_INTERESTED', endedAt: new Date(NOW.getTime() - 4 * DAY), nextActionAt: null } });
      await tick(NOW);
      await tick(NOW);
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0].bodyText).not.toContain('Zodo');
      await reply(w, 'The price was too high.', new Date(NOW.getTime() + 3_600_000));
      brain('other', { message: 'But we can...' });
      await tick(new Date(NOW.getTime() + 2 * 3_600_000));
      await tick(new Date(NOW.getTime() + 3 * 3_600_000));
      expect((await events(w, 'FEEDBACK_RECEIVED'))[0].summary).toContain('The price was too high.');
      expect(await events(w, 'FEEDBACK_RECEIVED')).toHaveLength(1);
      expect(sentEmails).toHaveLength(1);
    });

    it('asks a new client once, a week after they bought', async () => {
      const w = await seed({ settings: { feedbackEnabled: true }, lead: { status: 'WON', converted: true, convertedAt: new Date(NOW.getTime() - 8 * DAY) }, enrollment: { status: 'COMPLETED', outcome: 'CONVERTED', endedAt: new Date(NOW.getTime() - 8 * DAY), nextActionAt: null } });
      await tick(NOW);
      await tick(NOW);
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0].bodyText).toContain('Thank you for choosing us');
    });

    it('never asks after a person took over or stopped the AI', async () => {
      for (const over of [{ outcome: 'TAKEN_OVER' }, { outcome: 'INTERESTED', stopReason: 'Stopped by a user' }]) {
        await seed({ settings: { feedbackEnabled: true }, lead: { converted: true, convertedAt: new Date(NOW.getTime() - 8 * DAY), status: 'WON' }, enrollment: { status: 'STOPPED', endedAt: new Date(NOW.getTime() - 9 * DAY), nextActionAt: null, ...over } });
      }
      await tick(NOW);
      expect(sentEmails).toHaveLength(0);
    });

    it('an away message is read once and is not the answer; the real answer still counts', async () => {
      const asked1 = new Date(NOW.getTime() - 2 * DAY);
      const w = await seed({ settings: { feedbackEnabled: true }, enrollment: { status: 'COMPLETED', outcome: 'NOT_INTERESTED', endedAt: new Date(NOW.getTime() - 5 * DAY), nextActionAt: null, feedbackAskedAt: asked1, lastInboundAt: new Date(NOW.getTime() - 5 * DAY) } });
      await reply(w, 'I am away until Monday.', new Date(NOW.getTime() - DAY));
      heardAs('out_of_office');
      for (const minutes of [0, 11, 22, 33]) await sweepFeedback(new Date(NOW.getTime() + minutes * 60_000));
      expect(asked.filter((q) => q.name === 'ai_rep_reply')).toHaveLength(1);
      expect((await enr(w)).feedbackAt).toBeNull();
      await reply(w, 'The price was too high for us.', new Date(NOW.getTime() + 40 * 60_000));
      heardAs('other');
      await sweepFeedback(new Date(NOW.getTime() + 60 * 60_000));
      expect((await events(w, 'FEEDBACK_RECEIVED'))[0].summary).toContain('price was too high');
    });

    it('"write to me in two weeks" after the meeting: that message goes out on the day', async () => {
      const w = await seed({ enrollment: { nextActionType: 'MEETING_WAIT', nextActionAt: new Date(NOW.getTime() + 3 * DAY) } });
      await reply(w, 'Please write to me in two weeks.');
      brain('other', { move: 'follow_up_later', follow_up_days: 14 });
      await run(w);
      expect(sentEmails).toHaveLength(0);
      const day = new Date(NOW.getTime() + 14 * DAY + 60_000);
      await run(w, day);
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0].bodyText).toContain('You asked me to get back to you');
      expect((await enr(w)).status).toBe('ACTIVE');
    });

    it('never asks a lead who opted out, or when switched off', async () => {
      const old = { status: 'COMPLETED', outcome: 'NOT_INTERESTED', endedAt: new Date(NOW.getTime() - 4 * DAY), nextActionAt: null };
      const w = await seed({ settings: { feedbackEnabled: true }, enrollment: old });
      await prisma.emailSuppression.create({ data: { tenantId: w.owner.tenantId, email: w.lead.email, reason: 'UNSUBSCRIBED' } as any });
      await seed({ enrollment: old });
      await tick(NOW);
      expect(sentEmails).toHaveLength(0);
    });
  });
});
