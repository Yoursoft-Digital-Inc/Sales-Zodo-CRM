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

  describe('full autopilot', () => {
    const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
    const { updateSettings, getSettings } = require('../../src/modules/ai-rep/ai-rep.settings');
    const FULL = { fullAutopilot: true, convertMode: 'AUTO', continueAfterCallEnabled: true };
    const think = (category: string, over: any) => brain(category, { person_needed: 'none', unanswered_question: '', ...over });
    const notices = (w: World) => prisma.notification.findMany({ where: { tenantId: w.owner.tenantId } });

    it('switching it on sets what would make the AI wait; changing one of those switches it off', async () => {
      const w = await seed({ settings: { mode: 'APPROVE_FIRST' } });
      await updateSettings(w.owner.tenantId, w.owner.userId, { fullAutopilot: true });
      expect(await getSettings(w.owner.tenantId)).toMatchObject({ fullAutopilot: true, mode: 'AUTOPILOT', continueAfterCallEnabled: true, convertMode: 'AUTO', bookingEnabled: false });
      await updateSettings(w.owner.tenantId, w.owner.userId, { emailSteps: 4, stepGapDays: [0, 3, 7, 12], mode: 'AUTOPILOT' });
      expect((await getSettings(w.owner.tenantId)).fullAutopilot).toBe(true);
      await updateSettings(w.owner.tenantId, w.owner.userId, { convertMode: 'ASK' });
      expect(await getSettings(w.owner.tenantId)).toMatchObject({ fullAutopilot: false, mode: 'AUTOPILOT' });
      const b = await seed();
      await avail.updateAvailability(b.owner.tenantId, b.owner.userId, { enabled: true, bufferMinutes: 0 });
      await updateSettings(b.owner.tenantId, b.owner.userId, { fullAutopilot: true });
      expect((await getSettings(b.owner.tenantId)).bookingEnabled).toBe(true);
    });

    it.each(['complaint', 'legal', 'asked_for_person'])('stops for: %s', async (person_needed) => {
      const w = await seed({ settings: FULL });
      await reply(w, 'I want to talk about something serious.');
      think('question', { person_needed, message: 'Sorry to hear that.' });
      await run(w);
      expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN' });
      expect(sentEmails).toHaveLength(0);
    });

    it('a complaint inside a refusal still reaches a person', async () => {
      const w = await seed({ settings: FULL });
      await reply(w, 'Not interested, and your last call was rude.');
      think('not_interested', { person_needed: 'complaint', move: 'stop' });
      await run(w);
      expect((await enr(w)).status).toBe('WAITING_HUMAN');
    });

    it('a question it cannot answer: says so, goes on and tells the owner', async () => {
      const w = await seed({ settings: { ...FULL, knowledgeGapsEnabled: true } });
      await reply(w, 'Does it work with Dentrix?');
      think('question', { message: 'I do not have that detail and passed it to the team. How many patients do you see a week?', unanswered_question: 'Does it work with Dentrix?' });
      await run(w);
      expect((await enr(w)).status).toBe('ACTIVE');
      expect(sentEmails).toHaveLength(1);
      expect((await notices(w)).some((n: any) => /does not know/.test(n.title))).toBe(true);
      expect(await prisma.aiRepKnowledgeGap.count({ where: { tenantId: w.owner.tenantId } })).toBe(1);
      const next = asked.find((q) => /next/.test(q.name));
      expect(next.schema.properties.move.enum).not.toContain('hand_over');
      expect(next.system).not.toContain('hand_over');
    });

    it('a price it may not promise is written again, then a ready-made text goes, and after two of those a person takes over', async () => {
      const w = await seed({ settings: FULL });
      for (let i = 0; i < 3; i++) {
        const at = new Date(NOW.getTime() + i * DAY);
        await reply(w, `Give me half price please (${i})`, new Date(at.getTime() - 60 * 60_000));
        asked.length = 0;
        think('question', { message: 'Sure, 50% off for you.' });
        await run(w, at);
        expect(asked.filter((q) => /next/.test(q.name))).toHaveLength(2);
        expect(sentEmails).toHaveLength(Math.min(i + 1, 2));
        expect((await enr(w)).status).toBe(i < 2 ? 'ACTIVE' : 'WAITING_HUMAN');
      }
      expect(JSON.stringify(sentEmails)).not.toContain('50%');
    });

    it('the model down twice is a failure: a person gets it', async () => {
      const w = await seed({ settings: FULL });
      await reply(w, 'Tell me more.');
      heardAs('interested');
      await run(w);
      expect((await enr(w)).status).toBe('WAITING_HUMAN');
      expect(asked.filter((q) => /next/.test(q.name))).toHaveLength(2);
    });

    it('an answer that does not say whether a person is needed is not acted on', async () => {
      const w = await seed({ settings: FULL });
      await reply(w, 'Tell me more.');
      brain('interested', { message: 'Happy to.' });
      await run(w);
      expect(sentEmails).toHaveLength(0);
      expect((await enr(w)).status).toBe('WAITING_HUMAN');
    });

    it('a lead who does not want it is stopped, not handed over', async () => {
      const w = await seed({ settings: FULL });
      await reply(w, 'We went with someone else.');
      think('other', { move: 'stop' });
      await run(w);
      expect(await enr(w)).toMatchObject({ status: 'STOPPED', outcome: 'NOT_INTERESTED' });
    });

    it('unclear words about buying: asks for a clear yes, then makes the client from it', async () => {
      const w = await seed({ settings: FULL });
      await reply(w, 'Sounds good to me');
      think('interested', { move: 'close', message: 'Great.', agreed_words: 'yes go ahead' });
      await run(w);
      expect(await clients(w)).toBe(0);
      expect(sentEmails[0].bodyText).toContain('would you like to go ahead');
      const at = new Date(NOW.getTime() + DAY);
      await reply(w, 'Yes, please go ahead', new Date(at.getTime() - 60 * 60_000));
      think('interested', { move: 'close', message: 'Thank you.', agreed_words: 'Yes, please go ahead' });
      expect(await run(w, at)).toMatchObject({ detail: 'converted' });
      expect(await clients(w)).toBe(1);
    });

    it('a document that already has a client: that client is used, no second one', async () => {
      const w = await seed({ settings: FULL });
      const client = await prisma.client.create({ data: { tenantId: w.owner.tenantId, clientName: 'Another Name Inc', primaryEmail: 'office@another-name-qa.com', primaryPhone: '+14165550111' } as any });
      await prisma.quote.create({ data: { tenantId: w.owner.tenantId, leadId: w.lead.id, clientId: client.id, subtotal: 100, total: 100, validUntil: new Date(NOW.getTime() + 30 * DAY), quoteNumber: `Q-${randomUUID().slice(0, 8)}`, status: 'ACCEPTED' } as any });
      await sweepWon(NOW);
      expect(await clients(w)).toBe(1);
      expect(await leadOf(w)).toMatchObject({ converted: true, convertedToClientId: client.id });
      expect(await enr(w)).toMatchObject({ status: 'COMPLETED', outcome: 'CONVERTED' });
    });

    it('another number for the call: saved as the main one, the old one is kept', async () => {
      const w = await seed({ settings: { ...FULL, callsEnabled: true, voiceAgentId: 'v', callDays: [0, 1, 2, 3, 4, 5, 6], plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'CALL', day: 1 }] as any }, enrollment: { planStep: 1 } });
      await reply(w, 'Please call me on 416 555 0199 instead.');
      think('interested', { move: 'call', lead_phone: '416 555 0199' });
      await run(w);
      expect(await leadOf(w)).toMatchObject({ phone: '+14165550199', mobileNo: w.lead.phone });
      expect(await enr(w)).toMatchObject({ status: 'ACTIVE', nextActionType: 'CALL' });
    });

    it('by text message: a question goes on, a complaint stops', async () => {
      for (const [person_needed, status, sent] of [['none', 'ACTIVE', 1], ['complaint', 'WAITING_HUMAN', 0]] as const) {
        texts.length = 0;
        const w = await seed({ settings: { ...FULL, smsEnabled: true } });
        await prisma.aiRepMessage.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, channel: 'SMS', direction: 'INBOUND', status: 'RECEIVED', body: 'Can I get it cheaper?', fromNumber: w.lead.phone, toNumber: '+14165550100', idempotencyKey: `in-${w.enrollment.id}`, createdAt: new Date(NOW.getTime() - 30 * 60_000) } });
        think('question', { person_needed, message: '' });
        answers.ai_rep_message_reply = { category: 'question', summary: 'x', answer: 'An answer of the first reader', confident: true, stopAll: false };
        await run(w);
        expect((await enr(w)).status).toBe(status);
        expect(texts).toHaveLength(sent);
        if (sent) expect(texts[0]).toContain('passed this on to our team');
      }
    });

    it('somebody else in the thread: the AI goes on and tells the owner, unless they complain', async () => {
      for (const [person_needed, status] of [['none', 'ACTIVE'], ['complaint', 'WAITING_HUMAN']] as const) {
        const w = await seed({ settings: { ...FULL, threadMatchEnabled: true } });
        const id = `<${randomUUID()}@qa.local>`;
        const mine = await prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: w.owner.email, toAddresses: [{ email: w.lead.email, name: '' }], subject: 'Hello', bodyText: 'Hi', status: 'SENT', folder: 'SENT', messageId: id, threadId: id, leadId: w.lead.id, sentAt: new Date(NOW.getTime() - DAY) } as any });
        await prisma.aiRepEvent.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'EMAIL_SENT', channel: 'EMAIL', emailId: mine.id, summary: 'sent', createdAt: new Date(NOW.getTime() - DAY) } });
        await prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: 'colleague@elsewhere-qa.com', toAddresses: [{ email: w.owner.email, name: '' }], subject: 'Re: Hello', bodyText: 'I look after this now.', status: 'RECEIVED', folder: 'INBOX', threadId: id, referenceIds: [id], receivedAt: new Date(NOW.getTime() - 60 * 60_000) } as any });
        think('other', { person_needed, message: 'Hello' });
        await run(w);
        expect((await enr(w)).status).toBe(status);
        expect(sentEmails).toHaveLength(0);
        expect((await notices(w)).length).toBeGreaterThan(0);
      }
    });

    it('a call with nothing written down does not stop the plan', async () => {
      const w = await seed({ settings: { ...FULL, callsEnabled: true }, enrollment: { nextActionType: 'AFTER_CALL', nextActionAt: NOW } });
      await prisma.aiRepCall.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, idempotencyKey: randomUUID(), platformCallId: randomUUID(), toNumber: w.lead.phone, status: 'COMPLETED', salesOutcome: 'UNCLEAR', startedAt: new Date(NOW.getTime() - 10 * 60_000), resultHandledAt: NOW } });
      await run(w);
      const row = await enr(w);
      expect(row).toMatchObject({ status: 'ACTIVE', nextActionType: 'EMAIL' });
      expect(row.nextActionAt.getTime()).toBeGreaterThan(NOW.getTime());
    });

    it('a planned email with an offer the business never made is written once more, then a person gets it', async () => {
      process.env.ANTHROPIC_API_KEY = 'not-a-key';
      try {
        for (const [second, sent, status] of [['Hi Priya, how do patients book with you today?', 1, 'ACTIVE'], ['Hi Priya, still 50% off.', 0, 'WAITING_HUMAN']] as const) {
          sentEmails.length = 0;
          const w = await seed({ settings: { ...FULL, researchEnabled: true }, enrollment: { step: 0, nextActionAt: NOW } });
          answers = { ai_rep_research: RESEARCH };
          let n2 = 0;
          answers.email_draft = () => ({ subject: 'An idea', body: n2++ ? second : 'Hi Priya, you get 50% off this week.' });
          await run(w);
          expect(sentEmails).toHaveLength(sent);
          expect((await enr(w)).status).toBe(status);
        }
      } finally {
        delete process.env.ANTHROPIC_API_KEY;
      }
    });

    describe('found in the review', () => {
      const text = (w: World, body: string, over: any = {}) =>
        prisma.aiRepMessage.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, channel: 'SMS', direction: 'INBOUND', status: 'RECEIVED', body, fromNumber: w.lead.phone, toNumber: '+14165550100', idempotencyKey: `in-${randomUUID()}`, createdAt: new Date(NOW.getTime() - 30 * 60_000), ...over } });
      const PHONE = { ...FULL, callsEnabled: true, voiceAgentId: 'v', callDays: [0, 1, 2, 3, 4, 5, 6], plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'CALL', day: 1 }, { channel: 'EMAIL', day: 4 }] as any };
      const talked = async (w: World, salesOutcome: string) => {
        const call = await prisma.aiRepCall.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, idempotencyKey: randomUUID(), platformCallId: randomUUID(), toNumber: w.lead.phone, status: 'DIALING', startedAt: new Date(NOW.getTime() - 10 * 60_000) } });
        await applyCallResult(w.owner.tenantId, call.id, { status: 'COMPLETED', salesOutcome, summary: 'They talked.', transcript: [{ speaker: 'lead', text: 'I want a real person to call me' }], durationSeconds: 90, endedAt: NOW.toISOString() }, NOW);
      };

      it('1: a stop to texts goes along to the new number', async () => {
        const w = await seed({ settings: PHONE, enrollment: { planStep: 1 } });
        await prisma.aiRepSuppression.create({ data: { tenantId: w.owner.tenantId, channel: 'SMS', value: w.lead.phone, reason: 'OPT_OUT' } });
        await reply(w, 'Please call me on 416 555 0199 instead.');
        think('interested', { move: 'call', lead_phone: '416 555 0199' });
        await run(w);
        expect((await leadOf(w)).phone).toBe('+14165550199');
        expect(await prisma.aiRepSuppression.count({ where: { tenantId: w.owner.tenantId, channel: 'SMS', value: '+14165550199' } })).toBe(1);
        expect(await prisma.aiRepSuppression.count({ where: { tenantId: w.owner.tenantId, channel: 'WHATSAPP' } })).toBe(0);
      });

      it.each(['+1 900 555 0199', '+44 20 7946 0958', '+1 876 555 0199'])('12: %s is not dialled; the lead is asked for another number', async (number) => {
        const w = await seed({ settings: PHONE, enrollment: { planStep: 1 } });
        await reply(w, `Please call me on ${number} instead.`);
        think('interested', { move: 'call', lead_phone: number, message: 'I will call you there.' });
        await run(w);
        expect((await leadOf(w)).phone).toBe(w.lead.phone);
        expect(sentEmails[0].bodyText).toContain('I cannot call that number');
        expect((await enr(w)).status).toBe('ACTIVE');
      });

      it('2: a sure answer of the first reader is not sent when the thinking step failed', async () => {
        const w = await seed({ settings: { ...FULL, smsEnabled: true } });
        await reply(w, 'Your invoice is wrong and I file a claim. What are your hours?');
        heardAs('question');
        answers.ai_rep_reply.answer = { subject: 'Re: Hello', body: 'We are open from 9 to 5.' };
        await run(w);
        expect(sentEmails).toHaveLength(0);
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        const t = await seed({ settings: { ...FULL, smsEnabled: true } });
        await text(t, 'Your invoice is wrong. What are your hours?');
        answers = { ai_rep_message_reply: { category: 'question', summary: 'x', answer: 'We are open from 9 to 5.', confident: true, stopAll: false } };
        await run(t);
        expect(texts).toHaveLength(0);
        expect((await enr(t)).status).toBe('WAITING_HUMAN');
      });

      it('3: a colleague writing does not delete the answer that waits for the morning', async () => {
        const night = new Date('2026-12-10T02:00:00Z');
        const w = await seed({ settings: { ...FULL, threadMatchEnabled: true } });
        const id = `<${randomUUID()}@qa.local>`;
        const mine = await prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: w.owner.email, toAddresses: [{ email: w.lead.email, name: '' }], subject: 'Hello', bodyText: 'Hi', status: 'SENT', folder: 'SENT', messageId: id, threadId: id, leadId: w.lead.id, sentAt: new Date(NOW.getTime() - DAY), createdAt: new Date(NOW.getTime() - DAY) } as any });
        await prisma.aiRepEvent.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'EMAIL_SENT', channel: 'EMAIL', emailId: mine.id, summary: 'sent', createdAt: new Date(NOW.getTime() - DAY) } });
        await reply(w, 'How does it work?', new Date(night.getTime() - 2 * 60 * 60_000));
        think('question', { message: 'Patients book online.' });
        await run(w, night);
        const waiting = await enr(w);
        expect(waiting.pendingDraft).toMatchObject({ kind: 'ANSWER_LATER' });
        await prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: 'colleague@elsewhere-qa.com', toAddresses: [{ email: w.owner.email, name: '' }], subject: 'Re: Hello', bodyText: 'Adding myself here.', status: 'RECEIVED', folder: 'INBOX', threadId: id, referenceIds: [id], receivedAt: new Date(night.getTime() - 60 * 60_000) } as any });
        think('other', { message: 'Hi' });
        await run(w, night);
        expect(await enr(w)).toMatchObject({ pendingDraft: { kind: 'ANSWER_LATER' }, nextActionAt: waiting.nextActionAt });
        await run(w, new Date('2026-12-10T15:00:00Z'));
        expect(sentEmails).toHaveLength(1);
        expect(sentEmails[0].bodyText).toContain('Patients book online.');
      });

      it('4: "I passed it to the team" always reaches the owner', async () => {
        for (const over of [{ for_team: true, message: 'I will have the contract sent.' }, { message: 'I have passed this on to our team.' }]) {
          const w = await seed({ settings: FULL });
          await reply(w, 'Please send me the contract.');
          think('question', over);
          await run(w);
          expect((await enr(w)).status).toBe('ACTIVE');
          expect((await notices(w)).some((x: any) => /waiting for something/.test(x.title))).toBe(true);
        }
      });

      it('5: a meeting time that is in no calendar reaches the owner, by email and by text', async () => {
        for (const by of ['email', 'text']) {
          const w = await seed({ settings: { ...FULL, smsEnabled: true } });
          await (by === 'email' ? reply(w, 'Tuesday at 10 works') : text(w, 'Tuesday at 10 works'));
          think('meeting_request', { move: 'offer_meeting', message: 'Thank you, I will confirm Tuesday.' });
          answers.ai_rep_message_reply = { category: 'meeting_request', summary: 'x', answer: '', confident: true, stopAll: false };
          await run(w);
          expect((await enr(w)).status).toBe('ACTIVE');
          const told = (await notices(w)).find((x: any) => /wants a meeting/.test(x.title));
          expect(told.message).toContain('Tuesday at 10 works');
        }
      });

      it('6: continue on a lead who already bought makes the client and sells nothing', async () => {
        const w = await seed({ settings: { convertMode: 'ASK' } });
        await prisma.quote.create({ data: { tenantId: w.owner.tenantId, leadId: w.lead.id, subtotal: 100, total: 100, validUntil: new Date(NOW.getTime() + 30 * DAY), quoteNumber: `Q-${randomUUID().slice(0, 8)}`, status: 'ACCEPTED' } as any });
        await sweepWon(NOW);
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        await prisma.aiRepSettings.update({ where: { tenantId: w.owner.tenantId }, data: FULL });
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        expect(await clients(w)).toBe(1);
        expect(await enr(w)).toMatchObject({ status: 'COMPLETED', outcome: 'CONVERTED' });
        await run(w);
        expect(sentEmails).toHaveLength(0);
      });

      it('6: a name that is missing is said, and the lead keeps waiting', async () => {
        const w = await seed({ settings: FULL, lead: { companyName: null, lastName: '' }, enrollment: { status: 'WAITING_HUMAN', closing: { source: 'WRITTEN_YES', evidence: 'yes', at: NOW.toISOString() } } });
        await expect(aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId })).rejects.toThrow('full name');
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
      });

      it('A: a yes that was followed by a complaint or a change of mind is not turned into a client', async () => {
        for (const over of [{ person_needed: 'complaint' }, null]) {
          const w = await seed({ settings: FULL, enrollment: { closing: { source: 'WRITTEN_YES', evidence: 'yes, go ahead', at: new Date(NOW.getTime() - 100 * 60_000).toISOString(), askedAt: new Date(NOW.getTime() - 100 * 60_000).toISOString() } } });
          await reply(w, 'Wait, we changed our mind.');
          if (over) think('other', over);
          else heardAs('other'); // the model is down
          await run(w);
          expect((await enr(w)).status).toBe('WAITING_HUMAN');
          await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
          expect(await clients(w)).toBe(0);
          expect((await enr(w)).status).toBe('ACTIVE');
          answers = {};
        }
      });

      it('B: a call, then an email, then continue: the same call is not made again', async () => {
        const w = await seed({ settings: { ...PHONE, fullAutopilot: false, continueAfterCallEnabled: false }, enrollment: { planStep: 1, nextActionType: 'CALL', nextActionAt: NOW } });
        await talked(w, 'INTERESTED');
        await prisma.aiRepEvent.updateMany({ where: { enrollmentId: w.enrollment.id }, data: { createdAt: new Date(Date.now() - 90 * 60_000) } });
        await reply(w, 'And one more question: how does it work?', new Date(NOW.getTime() - 5 * 60_000));
        heardAs('question');
        await run(w);
        expect(await events(w, 'HANDOVER')).toHaveLength(2);
        await prisma.aiRepSettings.update({ where: { tenantId: w.owner.tenantId }, data: FULL });
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        expect(await enr(w)).toMatchObject({ status: 'ACTIVE', planStep: 2, nextActionType: 'EMAIL' });
        // Waiting again later, with no new call: the plan is not moved a second time.
        await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { status: 'WAITING_HUMAN', planStep: 1, nextActionType: 'CALL', leaseUntil: null } });
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        expect(await enr(w)).toMatchObject({ planStep: 1, nextActionType: 'CALL' });
      });

      it("C: the owner's own block goes along as the owner's, so they can lift it", async () => {
        const w = await seed({ settings: PHONE, enrollment: { planStep: 1 } });
        await prisma.aiRepSuppression.create({ data: { tenantId: w.owner.tenantId, channel: 'SMS', value: w.lead.phone, reason: 'MANUAL' } });
        await reply(w, 'Please call me on 416 555 0198 instead.');
        think('interested', { move: 'call', lead_phone: '416 555 0198' });
        await run(w);
        expect(await prisma.aiRepSuppression.findFirst({ where: { tenantId: w.owner.tenantId, value: '+14165550198' } })).toMatchObject({ reason: 'MANUAL' });
      });

      it('D: the check of the call fails: no call back', async () => {
        const w = await seed({ settings: PHONE, enrollment: { planStep: 1, nextActionType: 'CALL' } });
        await talked(w, 'CALLBACK_REQUESTED');
        for (let i = 0; i < 100 && (await enr(w)).status !== 'WAITING_HUMAN'; i++) await new Promise((r) => setTimeout(r, 20));
        const waits = await enr(w);
        expect(waits.status).toBe('WAITING_HUMAN');
        // Nothing was wrong: the owner lets it go on, and the call they asked for still comes.
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        expect(await enr(w)).toMatchObject({ status: 'ACTIVE', planStep: 1, nextActionType: 'CALL' });
      });

      it('a yes by text and an unsure call after it: no client', async () => {
        const w = await seed({ settings: FULL, lead: { email: '' }, enrollment: { nextActionType: 'CALL', closing: { source: 'WRITTEN_YES', evidence: 'yes', at: new Date(NOW.getTime() - DAY).toISOString() } } });
        await talked(w, 'UNCLEAR');
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        expect(await clients(w)).toBe(0);
      });

      it('a client that cannot be made is said, not shown as done', async () => {
        const { leadsService } = require('../../src/modules/leads/leads.service');
        const fail = jest.spyOn(leadsService, 'convertToClient').mockRejectedValueOnce(new Error('no'));
        const w = await seed({ settings: FULL, enrollment: { status: 'WAITING_HUMAN', closing: { source: 'WRITTEN_YES', evidence: 'yes', at: NOW.toISOString() } } });
        await expect(aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId })).rejects.toThrow('convert the lead yourself');
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        expect(await events(w, 'RESUMED')).toHaveLength(0);
        fail.mockRestore();
      });

      it('E: numbers that cost extra are never ordinary ones', () => {
        const { sameRegion } = require('../../src/modules/ai-rep/voice/phone');
        for (const bad of ['+449098790000', '+447012345678', '+61190012345', '+4990012345678', '+34803123456']) expect(sameRegion(bad, ({ '+44': '+442079460958', '+61': '+61291234567', '+49': '+493012345678', '+34': '+34911234567' } as any)[bad.slice(0, 3)], null)).toBe(false);
        expect(sameRegion('+447911123456', '+442079460958', null)).toBe(true);
        expect(sameRegion('+919812345678', null, 'India')).toBe(true);
      });

      it('7: continue after a call goes past the call step, with and without an email address', async () => {
        for (const email of [undefined, null]) {
          const w = await seed({ settings: { ...PHONE, fullAutopilot: false, continueAfterCallEnabled: false }, enrollment: { planStep: 1, nextActionType: 'CALL', nextActionAt: NOW }, lead: email === null ? { email: '' } : {} });
          await talked(w, 'INTERESTED');
          expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN', planStep: 1 });
          await prisma.aiRepSettings.update({ where: { tenantId: w.owner.tenantId }, data: FULL });
          await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
          expect(await enr(w)).toMatchObject({ status: 'ACTIVE', planStep: 2, nextActionType: email === null ? 'EMAIL' : 'AFTER_CALL' });
        }
      });

      it('8: asking for a person on the phone stops the call back; off, it is called back as before', async () => {
        const w = await seed({ settings: PHONE, enrollment: { planStep: 1, nextActionType: 'CALL' } });
        think('other', { person_needed: 'asked_for_person' });
        await talked(w, 'CALLBACK_REQUESTED');
        for (let i = 0; i < 100 && (await enr(w)).status !== 'WAITING_HUMAN'; i++) await new Promise((r) => setTimeout(r, 20));
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        const no = await seed({ settings: PHONE, enrollment: { planStep: 1, nextActionType: 'CALL' } });
        think('not_interested', { person_needed: 'complaint' });
        await talked(no, 'NOT_INTERESTED');
        for (let i = 0; i < 100 && !(await notices(no)).some((x: any) => /needs you/.test(x.title)); i++) await new Promise((r) => setTimeout(r, 20));
        expect((await enr(no)).status).toBe('STOPPED');
        expect((await notices(no)).some((x: any) => /needs you/.test(x.title))).toBe(true);
        const off = await seed({ settings: { ...PHONE, fullAutopilot: false }, enrollment: { planStep: 1, nextActionType: 'CALL' } });
        asked.length = 0;
        await talked(off, 'CALLBACK_REQUESTED');
        expect(await enr(off)).toMatchObject({ status: 'ACTIVE', nextActionType: 'CALL' });
        expect(asked).toHaveLength(0);
      });

      it('9: a broken channel is not waited for without end; the weekend is', async () => {
        const send = require('../../src/modules/ai-rep/messaging/messaging-send').sendGuarded as jest.Mock;
        for (const [ahead, status] of [[15 * 60_000, 'WAITING_HUMAN'], [60 * 60 * 60_000, 'ACTIVE']] as const) {
          const w = await seed({ settings: { ...FULL, smsEnabled: true } });
          await text(w, 'How does it work?', { createdAt: new Date(NOW.getTime() - 21 * 60 * 60_000) });
          think('question', { message: 'Patients book online.' });
          answers.ai_rep_message_reply = { category: 'question', summary: 'x', answer: '', confident: true, stopAll: false };
          send.mockResolvedValueOnce({ status: 'not_now', reason: 'x', retryAt: new Date(NOW.getTime() + ahead) });
          await run(w);
          expect((await enr(w)).status).toBe(status);
        }
      });

      it('10: thirty answers is the end by text too, until a person lets it go on', async () => {
        const w = await seed({ settings: { ...FULL, smsEnabled: true } });
        await prisma.aiRepEvent.createMany({ data: Array.from({ length: 30 }, () => ({ tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'AUTO_REPLIED', channel: 'SMS', summary: 'x', createdAt: new Date(NOW.getTime() - 3 * DAY) })) });
        await text(w, 'And?');
        think('question', { message: 'Patients book online.' });
        answers.ai_rep_message_reply = { category: 'question', summary: 'x', answer: '', confident: true, stopAll: false };
        await run(w);
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        expect(texts).toHaveLength(0);
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        await run(w, new Date(Date.now() + 5 * 60_000));
        expect(texts).toHaveLength(1);
      });

      it('11: a planned email that crossed with the reply is not an answer to it', async () => {
        const w = await seed({ settings: FULL });
        await reply(w, 'Tell me more.');
        heardAs('interested');
        await run(w);
        expect((await enr(w)).status).toBe('WAITING_HUMAN');
        const crossed = await prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: w.owner.email, toAddresses: [{ email: w.lead.email, name: '' }], subject: 'Hello again', bodyText: 'Hi', status: 'SENT', folder: 'SENT', leadId: w.lead.id, sentAt: NOW, createdAt: NOW } as any });
        await prisma.aiRepEvent.create({ data: { tenantId: w.owner.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'EMAIL_SENT', channel: 'EMAIL', emailId: crossed.id, summary: 'sent', createdAt: NOW } });
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, { userId: w.owner.userId });
        think('interested', { message: 'Happy to.' });
        await run(w, new Date(NOW.getTime() + 60_000));
        expect(sentEmails).toHaveLength(1);
      });
    });

    describe('let the AI continue', () => {
      const actor = (w: World) => ({ userId: w.owner.userId });
      /** The lead wrote while the switch was off, so it waits for a person. */
      async function waiting() {
        const w = await seed();
        await reply(w, 'I am interested, tell me more.');
        brain('interested', { move: 'hand_over' });
        await run(w);
        expect(await enr(w)).toMatchObject({ status: 'WAITING_HUMAN', outcome: 'INTERESTED' });
        return w;
      }
      const on = (w: World) => prisma.aiRepSettings.update({ where: { tenantId: w.owner.tenantId }, data: FULL });

      it('needs the switch, reads the last email again and answers it once', async () => {
        const w = await waiting();
        await expect(aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, actor(w))).rejects.toThrow('Full autopilot');
        await on(w);
        await run(w);
        expect((await enr(w)).status).toBe('WAITING_HUMAN'); // the switch alone starts nothing
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, actor(w));
        expect(await enr(w)).toMatchObject({ status: 'ACTIVE', outcome: null, step: 1 });
        think('interested', { message: 'Happy to. How do patients book today?' });
        await run(w);
        await run(w);
        expect(sentEmails).toHaveLength(1);
        expect((await enr(w)).status).toBe('ACTIVE');
        await expect(aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, actor(w))).rejects.toThrow('not waiting');
      });

      it('an email the owner answered is not answered again', async () => {
        const w = await waiting();
        await on(w);
        await prisma.email.create({ data: { tenantId: w.owner.tenantId, fromAddress: w.owner.email, toAddresses: [{ email: w.lead.email, name: 'Priya' }], subject: 'Re: Hello', bodyText: 'I answered', status: 'SENT', folder: 'SENT', sentAt: new Date() } as any });
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, actor(w));
        think('interested', { message: 'Happy to.' });
        await run(w);
        expect(sentEmails).toHaveLength(0);
        const row = await enr(w);
        expect(row.status).toBe('ACTIVE');
        expect(row.nextActionAt.getTime()).toBeGreaterThan(NOW.getTime() + DAY);
      });

      it('after a complaint the same email is not read again', async () => {
        const w = await seed({ settings: FULL });
        await reply(w, 'Your call was rude.');
        think('other', { person_needed: 'complaint' });
        await run(w);
        await aiRepService.letContinue(w.owner.tenantId, w.enrollment.id, actor(w));
        await run(w);
        expect((await enr(w)).status).toBe('ACTIVE');
      });

      it("another workspace's lead is not found", async () => {
        const w = await waiting();
        const other = await seed({ settings: FULL });
        await expect(aiRepService.letContinue(other.owner.tenantId, w.enrollment.id, actor(other))).rejects.toThrow('not found');
      });
    });
  });
});
