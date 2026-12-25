/**
 * QA round 6: Phase 4 D1 (best time to call), D2 (first email test) and merge criterion M4, on the merged code.
 * Expected values are worked out by hand from the rules. No model call and nothing is sent: the model writer, the mail
 * service, the thinking step, the reply check and the send guard are stubbed.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  openai: () => {
    throw new Error('QA: no model');
  },
  countTokens: jest.fn(),
}));
const requests: any[] = [];
let failWrites = 0;
jest.mock('../../src/modules/sales-ai/write-email.service', () => ({
  writeEmailService: {
    write: jest.fn(async (_t: string, _u: string, _x: unknown, input: any) => {
      requests.push(input);
      if (failWrites > 0) {
        failWrites--;
        throw new Error('QA: the model failed');
      }
      return { subject: 'Hello', bodyText: 'Body', bodyHtml: '<p>Body</p>' };
    }),
  },
}));
jest.mock('../../src/modules/emails/emails.service', () => ({ emailsService: { sendEmail: jest.fn(async () => ({ id: undefined })) } }));
jest.mock('../../src/modules/ai-rep/ai-rep.step-brain', () => ({ decideStep: jest.fn(async () => null) }));
jest.mock('../../src/modules/ai-rep/ai-rep.replies', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.replies'),
  findNewReplies: jest.fn(async () => []),
}));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
}));

const d = dbEnabled() ? describe : describe.skip;

d('QA R6: P4 D1, D2 and M4', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const intro = require('../../src/modules/ai-rep/ai-rep.intro-test');
  const best = require('../../src/modules/ai-rep/ai-rep.best-time');
  const { applyCallResult } = require('../../src/modules/ai-rep/ai-rep.call-results');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { writeStepEmail } = require('../../src/modules/ai-rep/ai-rep.writer');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const KNOWLEDGE = { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] };
  const TEXTS = { a: 'Open with a question about their busiest season.', b: 'Open with a one-line customer story.' };
  // Wednesday 9 December 2026, 15:00 in Toronto (UTC-5).
  const NOW = new Date('2026-12-09T20:00:00Z');

  afterAll(async () => {
    for (const o of owners) await prisma.salesCall.deleteMany({ where: { tenantId: o.tenantId } });
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    requests.length = 0;
    failWrites = 0;
    best.clearBestTimeCache();
    jest.restoreAllMocks();
  });

  async function tenant(settings: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', knowledge: KNOWLEDGE, sendDays: [0, 1, 2, 3, 4, 5, 6], callStart: '09:30', callEnd: '17:30', callDays: [1, 2, 3, 4, 5], maxCallAttempts: 5, ...settings },
    });
    return o;
  }
  async function person(o: SeededOwner, data: Record<string, unknown> = {}) {
    const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'Q', lastName: 'Lead', email: `q-${randomUUID().slice(0, 8)}@r6-qa.invalid`, timezone: 'America/Toronto', ...data } });
    const e = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE', product: 'Zodo CRM', nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-01T00:00:00Z') },
    });
    return { lead, e };
  }
  type P = Awaited<ReturnType<typeof person>>;
  const callRow = (o: SeededOwner, p: P, status: string, startedAt: Date) => ({
    tenantId: o.tenantId,
    enrollmentId: p.e.id,
    leadId: p.lead.id,
    idempotencyKey: `k-${randomUUID()}`,
    toNumber: '+14165550102',
    status,
    startedAt,
  });
  /** `count` past calls at `utc` (HH:MM) on the day `daysAgo` days before NOW. */
  async function history(o: SeededOwner, p: P, utc: string, status: string, count: number, daysAgo = 3) {
    const day = new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    await prisma.aiRepCall.createMany({ data: Array.from({ length: count }, () => callRow(o, p, status, new Date(`${day}T${utc}:00Z`))) });
  }
  /** A call started at `at` gets `result` five minutes later; returns when the next call is planned. */
  async function result(o: SeededOwner, p: P, at: string, event: Record<string, unknown> = { status: 'NO_ANSWER' }) {
    best.clearBestTimeCache();
    const call = await prisma.aiRepCall.create({ data: { ...callRow(o, p, 'DIALING', new Date(at)) } });
    await prisma.aiRepEnrollment.update({ where: { id: p.e.id }, data: { callAttempts: 0, nextActionType: 'CALL' } });
    await applyCallResult(o.tenantId, call.id, { type: 'call.summarized', ...event }, new Date(new Date(at).getTime() + 5 * 60_000));
    const row = await prisma.aiRepEnrollment.findUnique({ where: { id: p.e.id } });
    return row.nextActionAt?.toISOString();
  }

  describe('D1 best time to call', () => {
    it('Q1: off, 49 answered, then 50; the same hour just missed; an hour with 9 calls; Friday', async () => {
      const o = await tenant();
      const p = await person(o);
      // Toronto 14:00 (19:00Z): 30 of 40. 11:00 (16:00Z): 11 of 20. 15:00 (20:00Z): 8 of 9. Answered = 49.
      await history(o, p, '19:00', 'COMPLETED', 30);
      await history(o, p, '19:00', 'NO_ANSWER', 10);
      await history(o, p, '16:00', 'COMPLETED', 11);
      await history(o, p, '16:00', 'BUSY', 9);
      await history(o, p, '20:00', 'COMPLETED', 8);
      await history(o, p, '20:00', 'VOICEMAIL', 1);
      // Switch off: missed Wednesday 10:15, a morning call, so Thursday at the middle of 09:30-17:30 = 13:30.
      expect(await result(o, p, '2026-12-09T15:15:00Z')).toBe('2026-12-10T18:30:00.000Z');
      await prisma.aiRepSettings.update({ where: { tenantId: o.tenantId }, data: { bestCallTimeEnabled: true } });
      // On with 49 answered: still the alternation (the earlier test call was only missed).
      expect(await result(o, p, '2026-12-09T15:15:00Z')).toBe('2026-12-10T18:30:00.000Z');
      // The 50th answered call: 14:00 (75%) beats 11:00 (12 of 21); 15:00 has too few calls.
      await history(o, p, '16:00', 'COMPLETED', 1);
      expect(await result(o, p, '2026-12-09T15:15:00Z')).toBe('2026-12-10T19:00:00.000Z');
      // Just missed at 14:20: the second best, 11:00.
      expect(await result(o, p, '2026-12-09T19:20:00Z')).toBe('2026-12-10T16:00:00.000Z');
      // Friday: the next calling day is Monday the 14th.
      expect(await result(o, p, '2026-12-11T15:15:00Z')).toBe('2026-12-14T19:00:00.000Z');
      const events = await prisma.aiRepEvent.findMany({ where: { tenantId: o.tenantId, type: 'RESCHEDULED' }, orderBy: { createdAt: 'asc' } });
      expect(events.map((x: any) => x.metadata.timing)).toEqual(['ALTERNATE', 'ALTERNATE', 'BEST_HOUR', 'BEST_HOUR', 'BEST_HOUR']);
    });

    it('Q2: the lead zone, only this business, only 180 days, a failed count, a call the lead asked for', async () => {
      const o = await tenant({ bestCallTimeEnabled: true });
      const other = await tenant({ bestCallTimeEnabled: true });
      const west = await person(o, { timezone: 'America/Vancouver' });
      const theirs = await person(other);
      await history(other, theirs, '16:00', 'COMPLETED', 80);
      await history(o, west, '22:00', 'COMPLETED', 60, 181); // too old
      expect((await best.answerStatsByHour(o.tenantId, NOW)).answered).toBe(0);
      await history(o, west, '22:00', 'COMPLETED', 60, 179); // June: 15:00 in Vancouver (summer time)
      expect((await best.answerStatsByHour(o.tenantId, NOW)).hours).toEqual([{ hour: 15, placed: 60, answered: 60 }]);
      expect(await result(o, west, '2026-12-09T18:15:00Z')).toBe('2026-12-10T23:00:00.000Z');

      // A count that fails: the alternation (missed 10:15 Vancouver, so 13:30 Thursday = 21:30Z).
      const spy = jest.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('QA: count failed'));
      expect(await result(o, west, '2026-12-09T18:15:00Z')).toBe('2026-12-10T21:30:00.000Z');
      spy.mockRestore();

      // The lead asks for a call back on Friday 11:10: that time is kept, not the best hour.
      expect(await result(o, west, '2026-12-09T18:15:00Z', { status: 'COMPLETED', salesOutcome: 'CALLBACK_REQUESTED', summary: 'call me', callbackAt: '2026-12-11T19:10:00Z' })).toBe('2026-12-11T19:10:00.000Z');
    });

    it('Q2: a lead with a country and no time zone is counted in the same zone it is called in', async () => {
      // The call engine dials such a lead on London time (the single zone of the country).
      const o = await tenant({ bestCallTimeEnabled: true });
      const uk = await person(o, { timezone: null, country: 'United Kingdom' });
      // 60 answered calls at 15:00 London = 15:00Z in December.
      await history(o, uk, '15:00', 'COMPLETED', 60);
      const hours = (await best.answerStatsByHour(o.tenantId, NOW)).hours;
      // Missed at 10:15 London: the retry should be 15:00 London on Thursday.
      const next = await result(o, uk, '2026-12-09T10:15:00Z');
      expect({ hour: hours[0].hour, next }).toEqual({ hour: 15, next: '2026-12-10T15:00:00.000Z' });
    });
  });

  describe('D2 first email test, and M4', () => {
    it('Q3: off, the writer request is the same with nothing saved and with saved texts switched off', async () => {
      const o = await tenant();
      const a = await person(o, { email: 'same@r6-qa.invalid' });
      expect((await processEnrollment(a.e.id, NOW)).outcome).toBe('sent');
      await intro.saveIntroTest(o.tenantId, o.userId, { enabled: false, ...TEXTS });
      await prisma.aiRepEnrollment.update({ where: { id: a.e.id }, data: { step: 0, nextActionAt: new Date('2026-12-01T00:00:00Z') } });
      expect((await processEnrollment(a.e.id, NOW)).outcome).toBe('sent');
      expect(requests[1]).toEqual(requests[0]);
      expect(JSON.stringify(requests)).not.toContain('intro_approach');
    });

    it('Q3: ten new leads split 5 and 5 through the engine', async () => {
      const o = await tenant();
      await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS });
      for (let i = 0; i < 10; i++) expect((await processEnrollment((await person(o)).e.id, NOW)).outcome).toBe('sent');
      expect(requests.filter((r) => r.instruction.includes(TEXTS.a))).toHaveLength(5);
      expect(requests.filter((r) => r.instruction.includes(TEXTS.b))).toHaveLength(5);
    });

    it('Q3: a retry after a failed write keeps its version', async () => {
      const o = await tenant();
      await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS });
      const p = await person(o);
      const random = jest.spyOn(Math, 'random').mockReturnValue(0.1); // a tie gives A
      failWrites = 1;
      expect((await processEnrollment(p.e.id, NOW)).outcome).toBe('error');
      random.mockReturnValue(0.9); // a tie would now give B
      await prisma.aiRepEnrollment.update({ where: { id: p.e.id }, data: { nextActionAt: new Date('2026-12-01T00:00:00Z') } });
      expect((await processEnrollment(p.e.id, NOW)).outcome).toBe('sent');
      const version = (r: any) => (r.instruction.includes(TEXTS.a) ? 'A' : r.instruction.includes(TEXTS.b) ? 'B' : 'none');
      expect(requests.map(version)).toEqual(['A', 'A']);
    });

    it('M4: the first email request carries the call history, the focus and the opening together', async () => {
      const o = await tenant();
      const p = await person(o);
      await writeStepEmail(p.e, p.lead, {
        knowledge: KNOWLEDGE,
        emailSteps: 4,
        introApproach: TEXTS.a,
        focus: 'their new warehouse',
        calls: [{ status: 'COMPLETED', startedAt: NOW, durationSeconds: 60, summary: 'asked about stock', nextAction: null, salesOutcome: 'INTERESTED' }],
      });
      expect(requests[0].instruction).toContain(`<intro_approach>${TEXTS.a}</intro_approach>`);
      expect(requests[0].instruction).toContain('<call_history>');
      expect(requests[0].knowledgeFacts).toContain('asked about stock');
      expect(requests[0].knowledgeFacts).toContain('<focus>\ntheir new warehouse\n</focus>');
    });

    it('Q4: refused at 99 sends, allowed at 100 each; undo resumes; a changed text starts from zero', async () => {
      const o = await tenant();
      const cfg = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS }, new Date('2026-12-01T00:00:00Z'));
      const p = await person(o);
      const sends = (v: string, count: number) =>
        prisma.aiRepEvent.createMany({
          data: Array.from({ length: count }, () => ({ tenantId: o.tenantId, enrollmentId: p.e.id, leadId: p.lead.id, type: 'EMAIL_SENT', summary: 's', metadata: { step: 1, introVariant: v, introTestId: cfg.testId }, createdAt: NOW })),
        });
      const pick = (v: string | null) => intro.pickIntroWinner(o.tenantId, o.userId, { variant: v });
      await sends('A', 99);
      await sends('B', 99);
      await expect(pick('A')).rejects.toThrow(/at least 100/);
      await sends('A', 1);
      await expect(pick('A')).rejects.toThrow(/at least 100/);
      await expect(pick('B')).rejects.toThrow(/at least 100/);
      await sends('B', 1);
      expect((await pick('A')).winner).toBe('A');
      expect(await intro.introForFirstEmail({ tenantId: o.tenantId })).toMatchObject({ variant: 'A', testId: null });
      expect((await pick(null)).winner).toBeNull();
      expect((await intro.introForFirstEmail({ tenantId: o.tenantId })).testId).toBe(cfg.testId);
      await pick('B');
      const changed = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, a: TEXTS.a, b: 'A different opening.' });
      expect(changed).toMatchObject({ winner: null });
      expect((await intro.introTestReport(o.tenantId)).variants.map((v: any) => v.sends)).toEqual([0, 0]);
      await expect(pick('A')).rejects.toThrow(/at least 100/);
    });
  });

  it('Q5: the report numbers match a hand count and a second business sees none of it', async () => {
    const o = await tenant({ bestCallTimeEnabled: true });
    const other = await tenant();
    const p = await person(o);
    await history(o, p, '19:00', 'COMPLETED', 30); // 14:00 Toronto: 30 of 40
    await history(o, p, '19:00', 'NO_ANSWER', 10);
    await history(o, p, '16:00', 'COMPLETED', 21); // 11:00: 21 of 30
    await history(o, p, '16:00', 'BUSY', 9);
    await history(o, p, '16:00', 'FAILED', 5); // never counted
    await history(o, p, '20:00', 'COMPLETED', 8); // 15:00: 8 of 9, too few to rank
    await history(o, p, '20:00', 'VOICEMAIL', 1);
    await history(o, p, '15:00', 'COMPLETED', 50, 200); // too old
    const ev = (who: P, type: string, at: string, metadata: Record<string, unknown>) =>
      prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: who.e.id, leadId: who.lead.id, type, channel: type === 'RESCHEDULED' ? 'CALL' : 'EMAIL', summary: 's', metadata, createdAt: new Date(at) } });
    // Retries in 1-9 December Toronto time: 2 at the best hour, 3 alternating; one a second before the range.
    await ev(p, 'RESCHEDULED', '2026-12-01T04:59:59Z', { timing: 'BEST_HOUR' });
    await ev(p, 'RESCHEDULED', '2026-12-01T05:00:00Z', { timing: 'BEST_HOUR' });
    await ev(p, 'RESCHEDULED', '2026-12-05T15:00:00Z', { timing: 'BEST_HOUR' });
    for (let i = 0; i < 3; i++) await ev(p, 'RESCHEDULED', '2026-12-06T15:00:00Z', { timing: 'ALTERNATE' });
    const a = '=HYPERLINK("x") open with a question';
    const cfg = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, a, b: TEXTS.b }, new Date('2026-12-01T00:00:00Z'));
    // A: 4 sends, 2 replied (1 interested). B: 5 sends, 1 replied (meeting), 1 away message.
    const replies: Record<string, Array<string | null>> = { A: ['interested', 'not_interested', null, null], B: ['meeting_request', 'out_of_office', null, null, null] };
    for (const [v, list] of Object.entries(replies)) {
      for (const category of list) {
        const q = await person(o);
        await ev(q, 'EMAIL_SENT', '2026-12-02T15:00:00Z', { step: 1, introVariant: v, introTestId: cfg.testId });
        if (category) await ev(q, 'REPLY_RECEIVED', '2026-12-03T15:00:00Z', { category });
      }
    }

    const mine = await getResults(o.tenantId, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    expect(mine.bestTime).toMatchObject({ enabled: true, answeredCalls: 59, placedCalls: 79, ready: true, retries: { bestHour: 2, alternate: 3 } });
    expect(mine.bestTime.topHours.map((h: any) => [h.hour, h.answered, h.placed, h.answerRate])).toEqual([[14, 30, 40, 0.75], [11, 21, 30, 0.7]]);
    expect(mine.introTest.variants.map((v: any) => [v.variant, v.sends, v.replied, v.replyRate, v.positive, v.positiveRate])).toEqual([['A', 4, 2, 0.5, 1, 0.25], ['B', 5, 1, 0.2, 1, 0.2]]);
    expect(mine.introTest).toMatchObject({ ready: false, leader: null, canPick: false });

    const theirs = await getResults(other.tenantId, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    expect(theirs.bestTime).toMatchObject({ answeredCalls: 0, placedCalls: 0, topHours: [], retries: { bestHour: 0, alternate: 0 } });
    expect(theirs.introTest.variants.map((v: any) => [v.text, v.sends])).toEqual([['', 0], ['', 0]]);
    if (process.env.QA_R6_OUT) writeFileSync(process.env.QA_R6_OUT, JSON.stringify({ mine, theirs }));
  });
});
