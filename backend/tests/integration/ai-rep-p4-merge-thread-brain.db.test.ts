/**
 * The merge of Phase 4 D3 (reply matching by thread) with the released reply brain and booking step, on a real database
 * and through the real engine, classifier and brain. A reply from another address than the lead's is never acted on by
 * the AI: nothing sent, booked or planned as a call, no phone or time zone learned; a person takes over. A colleague's
 * away message keeps an answer that waits for its sending time. Each case has its control with the lead's own address,
 * so the set-up is shown to be able to send, book and plan a call. Only the model, the two senders and the guard are
 * stubbed. Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

/** Every model request: which schema, and the user message it was given. */
const asked: Array<{ name: string; user: string }> = [];
let brain: Record<string, unknown> = {};
let focus = '';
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
            const category = reply.includes('AWAY') ? 'out_of_office' : reply.includes('QUESTION') ? 'question' : reply.includes('MEET') ? 'meeting_request' : 'interested';
            const answer = category === 'question' ? { subject: 'Re: Hello', body: 'It is 10 dollars.' } : null;
            out = { category, summary: 'wrote back', answer, confident: true };
          } else if (name === 'ai_rep_next_move') {
            out = { what_they_want: 'x', thinking: 'they want it', move: 'reply', follow_up_days: 0, message: 'Happy to help. Does Friday suit you?', call_at: '', cancel_call: false, lead_phone: '', lead_time_zone: '', facts_supported: true, ...brain };
          } else if (name === 'ai_rep_next_contact') {
            out = { thinking: 'as planned', move: 'EMAIL', focus, wait_days: 0 };
          } else if (name === 'ai_rep_slot_choice') out = { choice: 1 };
          return { usage: null, choices: [{ message: { content: JSON.stringify(out) } }] };
        }),
      },
    },
  }),
}));
const sendAsOwner = jest.fn(async () => ({ id: undefined }));
jest.mock('../../src/modules/ai-rep/ai-rep.writer', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.writer'),
  sendAsOwner: (...a: unknown[]) => (sendAsOwner as any)(...a),
}));
const sendToGuest = jest.fn(async () => ({ status: 'sent' }));
jest.mock('../../src/modules/ai-rep/booking/send', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/booking/send'),
  sendToGuest: (...a: unknown[]) => (sendToGuest as any)(...a),
}));
jest.mock('../../src/modules/ai-rep/booking/booking.hooks', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/booking/booking.hooks'),
  onMeetingBooked: jest.fn(async () => undefined),
}));
/** What the real step writer asked the email writer for (no email is written by a model). */
const written: Array<{ instruction: string; knowledgeFacts: string }> = [];
jest.mock('../../src/modules/sales-ai/write-email.service', () => ({
  writeEmailService: {
    write: jest.fn(async (_t: string, _u: string, _e: unknown, input: any) => {
      written.push(input);
      return { subject: 'Hello', bodyText: 'Hi', bodyHtml: '<p>Hi</p>' };
    }),
  },
}));
let holdUntil: Date | null = null;
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => (holdUntil ? { ok: false, retryAt: holdUntil, reason: 'outside the sending hours' } : { ok: true })),
}));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep: a thread-matched reply and the released reply brain (P4 merge)', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { saveIntroTest } = require('../../src/modules/ai-rep/ai-rep.intro-test');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');
  const LATER = new Date('2026-12-10T15:00:00Z');
  const STARTED = new Date('2026-12-02T00:00:00Z');
  const DUE = new Date('2026-12-20T00:00:00Z');
  const SLOT = '2026-12-14T16:00:00.000Z';

  afterAll(async () => {
    for (const o of owners) await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    asked.length = 0;
    brain = {};
    focus = '';
    written.length = 0;
    holdUntil = null;
    sendAsOwner.mockClear();
    sendToGuest.mockClear();
  });

  async function world(o2: { calls?: boolean; booking?: boolean; offered?: boolean; lead?: Record<string, unknown> } = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: {
        tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6], threadMatchEnabled: true,
        knowledge: { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] },
        ...(o2.calls ? { callsEnabled: true, voiceAgentId: 'agent-test', plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'CALL', day: 3 }] } : {}),
        ...(o2.booking ? { bookingEnabled: true } : {}),
      },
    });
    if (o2.booking) {
      await prisma.aiRepAvailability.create({ data: { tenantId: o.tenantId, userId: o.userId, enabled: true, timezone: 'America/Toronto', bookingToken: randomUUID() } });
    }
    const tag = randomUUID().slice(0, 8);
    const lead = await prisma.lead.create({
      data: { tenantId: o.tenantId, firstName: 'Lena', lastName: 'Lead', email: `lena-${tag}@acme-qa.com`, timezone: 'America/Toronto', ...(o2.lead ?? {}) },
    });
    const enrollment = await prisma.aiRepEnrollment.create({
      data: {
        tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, ownerEmployeeId: o.employeeId, status: 'ACTIVE', step: 1, planStep: 1,
        startedAt: STARTED, nextActionType: 'EMAIL', nextActionAt: DUE,
        ...(o2.offered ? { offeredSlots: [{ startsAt: SLOT }], offerChannel: 'EMAIL', bookingAttempts: 1 } : {}),
      },
    });
    const messageId = `<ai-${tag}@zodo-qa.test>`;
    const sent = await prisma.email.create({
      data: { tenantId: o.tenantId, messageId, fromAddress: o.email, toAddresses: [{ email: lead.email, name: '' }], subject: 'Hello', bodyText: 'Body', status: 'SENT', folder: 'SENT', sentAt: new Date('2026-12-03T14:00:00Z'), receivedAt: new Date('2026-12-03T14:00:00Z'), leadId: lead.id },
    });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: enrollment.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', emailId: sent.id, metadata: { step: 1 }, createdAt: new Date('2026-12-03T14:00:00Z') } });
    const colleague = `boss-${tag}@acme-qa.com`;
    const receive = (from: string, bodyText: string, at = '2026-12-05T10:00:00Z') =>
      prisma.email.create({ data: { tenantId: o.tenantId, fromAddress: from, threadId: messageId, toAddresses: [{ email: o.email, name: '' }], subject: 'Re: Hello', bodyText, status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date(at) } });
    const row = () => prisma.aiRepEnrollment.findUnique({ where: { id: enrollment.id } });
    const events = (type: string) => prisma.aiRepEvent.findMany({ where: { tenantId: o.tenantId, type }, orderBy: { createdAt: 'asc' } });
    return { o, lead, enrollment, colleague, receive, row, events };
  }

  async function nothingDone(w: Awaited<ReturnType<typeof world>>) {
    expect(sendAsOwner).not.toHaveBeenCalled();
    expect(sendToGuest).not.toHaveBeenCalled();
    expect(await prisma.aiRepMeeting.count({ where: { tenantId: w.o.tenantId } })).toBe(0);
    expect(await w.events('AUTO_REPLIED')).toHaveLength(0);
    expect(await w.events('MEETING_OFFERED')).toHaveLength(0);
    expect(await w.events('DECIDED')).toHaveLength(0);
    expect(await w.events('DETAILS_FOUND')).toHaveLength(0);
    // Only the classifier read it: no brain, no time choice, no place lookup.
    expect([...new Set(asked.map((a) => a.name))]).toEqual(['ai_rep_reply']);
    const lead = await prisma.lead.findUnique({ where: { id: w.lead.id } });
    expect(lead).toMatchObject({ phone: w.lead.phone, mobileNo: w.lead.mobileNo, timezone: w.lead.timezone, country: w.lead.country });
    const e = await w.row();
    expect(e).toMatchObject({ status: 'WAITING_HUMAN', pendingDraft: null });
    expect(await w.events('HANDOVER')).toHaveLength(1);
  }

  const call = { move: 'call', lead_phone: '+1 604 555 0142', lead_time_zone: 'America/Vancouver' };
  const callText = 'Please call me on +1 604 555 0142, I am in Vancouver';
  const noDetails = { timezone: null, city: 'Vancouver', state: 'BC', country: 'Canada' };

  it('control: the same question from the lead is answered by the brain', async () => {
    const w = await world();
    await w.receive(w.lead.email, 'QUESTION what does it cost?');
    expect((await processEnrollment(w.enrollment.id, NOW)).detail).toBe('auto_replied');
    expect(sendAsOwner).toHaveBeenCalledTimes(1);
  });

  it('a question from another address: nothing sent, no draft, a person gets it', async () => {
    const w = await world({ calls: true, booking: true });
    await w.receive(w.colleague, 'QUESTION what does it cost?');
    expect((await processEnrollment(w.enrollment.id, NOW)).detail).toBe('handover');
    await nothingDone(w);
  });

  it('interest or a meeting request from another address: no answer, no offered times, a person gets it', async () => {
    for (const text of ['We are keen', 'MEET us next week']) {
      asked.length = 0;
      const w = await world({ booking: true, calls: true });
      brain = { move: 'offer_meeting' };
      await w.receive(w.colleague, text);
      await processEnrollment(w.enrollment.id, NOW);
      await nothingDone(w);
      expect(await w.row()).toMatchObject({ outcome: 'INTERESTED', offeredSlots: null });
    }
  });

  it('control: the lead asking to meet is offered times; picking one books it', async () => {
    const a = await world({ booking: true });
    brain = { move: 'offer_meeting' };
    await a.receive(a.lead.email, 'MEET us next week');
    expect((await processEnrollment(a.enrollment.id, NOW)).detail).toBe('meeting_offered');
    expect(sendToGuest).toHaveBeenCalledTimes(1);

    const b = await world({ booking: true, offered: true });
    await b.receive(b.lead.email, '1');
    expect((await processEnrollment(b.enrollment.id, NOW)).detail).toBe('meeting_booked');
    expect(await prisma.aiRepMeeting.count({ where: { tenantId: b.o.tenantId } })).toBe(1);
  });

  it('a chosen time from another address books nothing', async () => {
    const w = await world({ booking: true, offered: true });
    await w.receive(w.colleague, '1');
    await processEnrollment(w.enrollment.id, NOW);
    await nothingDone(w);
  });

  it('control: the lead asking for a call gets it planned, and the number is saved', async () => {
    const w = await world({ calls: true });
    brain = call;
    await w.receive(w.lead.email, callText);
    expect((await processEnrollment(w.enrollment.id, NOW)).detail).toBe('call_next');
    expect(await w.row()).toMatchObject({ nextActionType: 'CALL', status: 'ACTIVE' });
    expect((await prisma.lead.findUnique({ where: { id: w.lead.id } })).phone).toBe('+16045550142');
  });

  it('a call request from another address: no call planned, no phone or time zone learned', async () => {
    const w = await world({ calls: true });
    brain = call;
    await w.receive(w.colleague, callText);
    await processEnrollment(w.enrollment.id, NOW);
    await nothingDone(w);
    expect((await w.row()).nextActionType).toBe('EMAIL');
  });

  it('a call request from another address with no place on the lead: no place is worked out for them', async () => {
    const w = await world({ lead: noDetails });
    brain = call;
    await w.receive(w.colleague, callText);
    await processEnrollment(w.enrollment.id, NOW);
    await nothingDone(w);
  });

  it('both wrote: the classifier and the brain read only the lead\'s words, and a person is told about the other', async () => {
    const w = await world({ calls: true });
    await w.receive(w.colleague, `COLLEAGUE-ONLY ${callText}`);
    await w.receive(w.lead.email, 'Thanks, noted', '2026-12-05T11:00:00Z');
    brain = { lead_phone: '+1 604 555 0142' };
    expect((await processEnrollment(w.enrollment.id, NOW)).detail).toBe('auto_replied');
    // The colleague's words are read once, on their own, only to notice a request to stop; never with the lead's or by the brain.
    const theirs = asked.filter((a) => a.user.includes('COLLEAGUE-ONLY'));
    expect(theirs.map((a) => a.name)).toEqual(['ai_rep_reply']);
    expect(theirs[0].user).not.toContain('Thanks, noted');
    expect((await prisma.lead.findUnique({ where: { id: w.lead.id } })).phone).toBeNull();
    expect((await w.row()).nextActionType).toBe('EMAIL');
    expect(await prisma.notification.count({ where: { tenantId: w.o.tenantId, title: { contains: 'Someone else also wrote' } } })).toBe(1);
  });

  it('a colleague\'s earlier words are not shown to the brain as the lead\'s', async () => {
    const w = await world();
    await w.receive(w.colleague, 'COLLEAGUE-ONLY we are keen');
    await processEnrollment(w.enrollment.id, NOW);
    await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { status: 'ACTIVE' } });
    asked.length = 0;
    await w.receive(w.lead.email, 'Thanks', '2026-12-06T10:00:00Z');
    await processEnrollment(w.enrollment.id, NOW);
    const seen = asked.find((a) => a.name === 'ai_rep_next_move')!.user;
    expect(seen).toMatch(/Someone else in the thread \(not the lead\): [^\n]*\nCOLLEAGUE-ONLY/);
    expect(seen).not.toMatch(/Lead: [^\n]*\nCOLLEAGUE-ONLY/);
  });

  it('a colleague\'s away message keeps the answer that waits for its sending time, and it still goes out', async () => {
    const w = await world();
    holdUntil = LATER;
    await w.receive(w.lead.email, 'QUESTION what does it cost?');
    expect((await processEnrollment(w.enrollment.id, NOW)).detail).toBe('answer_scheduled');
    const waiting = (await w.row()).pendingDraft;
    expect(waiting).toMatchObject({ kind: 'ANSWER_LATER' });

    await w.receive(w.colleague, 'AWAY until Monday', '2026-12-05T11:00:00Z');
    expect((await processEnrollment(w.enrollment.id, NOW)).detail).toBe('out_of_office_other');
    const kept = await w.row();
    expect(kept.pendingDraft).toEqual(waiting);
    expect(kept.nextActionAt).toEqual(LATER);
    expect(sendAsOwner).not.toHaveBeenCalled();

    holdUntil = null;
    expect((await processEnrollment(w.enrollment.id, LATER)).detail).toBe('answer');
    expect(sendAsOwner).toHaveBeenCalledTimes(1);
  });

  it('any other reply from another address drops the waiting answer: a person takes over', async () => {
    const w = await world();
    holdUntil = LATER;
    await w.receive(w.lead.email, 'QUESTION what does it cost?');
    await processEnrollment(w.enrollment.id, NOW);
    await w.receive(w.colleague, 'QUESTION and the yearly price?', '2026-12-05T11:00:00Z');
    await processEnrollment(w.enrollment.id, NOW);
    expect(await w.row()).toMatchObject({ status: 'WAITING_HUMAN', pendingDraft: null });
    holdUntil = null;
    await processEnrollment(w.enrollment.id, LATER);
    expect(sendAsOwner).not.toHaveBeenCalled();
  });

  it('a colleague\'s away message is left out when the next step is decided', async () => {
    const w = await world();
    await prisma.aiRepSettings.update({ where: { tenantId: w.o.tenantId }, data: { plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'EMAIL', day: 3 }] } });
    await w.receive(w.colleague, 'AWAY until Monday');
    await processEnrollment(w.enrollment.id, NOW);
    asked.length = 0;
    holdUntil = null;
    await processEnrollment(w.enrollment.id, new Date(DUE.getTime() + 3600_000));
    const seen = asked.find((a) => a.name === 'ai_rep_next_contact');
    expect(seen).toBeDefined();
    expect(seen!.user).not.toContain('linked by the email thread');
  });

  it('the first email gets both the focus the AI chose and the D2 opening', async () => {
    const w = await world();
    await prisma.aiRepSettings.update({ where: { tenantId: w.o.tenantId }, data: { plan: [{ channel: 'EMAIL', day: 0 }, { channel: 'EMAIL', day: 3 }] } });
    await saveIntroTest(w.o.tenantId, w.o.userId, { enabled: true, a: 'OPENING-A about their site', b: 'OPENING-B about their bookings' });
    await prisma.aiRepEnrollment.update({ where: { id: w.enrollment.id }, data: { step: 0, planStep: 0, product: 'Zodo CRM', nextActionAt: NOW } });
    focus = 'FOCUS-X their slow follow-ups';
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).toBe('sent');
    expect(written).toHaveLength(1);
    expect(written[0].instruction).toMatch(/<intro_approach>OPENING-[AB] /);
    expect(written[0].knowledgeFacts).toContain('<focus>\nFOCUS-X their slow follow-ups\n</focus>');
  });
});
