/**
 * AI Sales Rep Phase 4 D2: intro variants, on a real database. Saving the test (a changed text starts a new test),
 * the even split through the real engine (approve-first and autopilot, the version kept on the draft and the send),
 * the counts behind the Results tab (sends, replies in the same run, away messages and other tests and tenants left
 * out), and the 100-send minimum before the owner can pick a version. The writer, the sending and the guard are
 * stubbed (no model call, nothing sent). Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
const written: any[] = [];
jest.mock('../../src/modules/ai-rep/ai-rep.writer', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.writer'),
  chooseProduct: jest.fn(async () => ({ product: 'Zodo CRM', reason: '' })),
  writeStepEmail: jest.fn(async (_e: unknown, _l: unknown, s: any) => {
    written.push(s);
    return { subject: 'Hello', bodyText: 'Body', bodyHtml: '<p>Body</p>', product: 'Zodo CRM', productReason: '' };
  }),
  sendAsOwner: jest.fn(async () => ({ id: undefined })),
}));
jest.mock('../../src/modules/ai-rep/ai-rep.replies', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.replies'),
  findNewReplies: jest.fn(async () => []),
}));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
}));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep intro variants (P4 D2)', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const intro = require('../../src/modules/ai-rep/ai-rep.intro-test');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const KNOWLEDGE = { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] };
  const TEXTS = { a: 'Open with a question about their busiest season.', b: 'Open with a one-line customer story.' };
  const NOW = new Date('2026-12-09T15:00:00Z');

  afterAll(async () => {
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    written.length = 0;
  });

  async function tenant(settings: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({ data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', knowledge: KNOWLEDGE, sendDays: [0, 1, 2, 3, 4, 5, 6], ...settings } });
    return o;
  }
  async function enrolled(o: SeededOwner, n: number) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'L', lastName: `${i}`, email: `l${i}-${randomUUID().slice(0, 6)}@intro-qa.com`, timezone: 'America/Toronto' } });
      out.push(await prisma.aiRepEnrollment.create({ data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE', nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-01T00:00:00Z') } }));
    }
    return out;
  }
  const event = (o: SeededOwner, e: any, type: string, at: Date, metadata: Record<string, unknown> = {}) =>
    prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: e.id, leadId: e.leadId, type, summary: type, channel: 'EMAIL', metadata, createdAt: at } });

  it('is off by default; a changed text starts a new test, the switch alone keeps it; tenants never share it', async () => {
    const o = await tenant();
    const other = await tenant();
    expect(await intro.getIntroTest(o.tenantId)).toMatchObject({ enabled: false, testId: null });
    await expect(intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, a: TEXTS.a, b: '' })).rejects.toThrow(/version B/);

    const first = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS }, NOW);
    expect(first).toMatchObject({ enabled: true, ...TEXTS, winner: null, startedAt: NOW.toISOString() });
    expect(first.testId).toEqual(expect.any(String));
    const off = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: false, ...TEXTS });
    expect(off).toMatchObject({ enabled: false, testId: first.testId });
    const on = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS });
    expect(on.testId).toBe(first.testId);
    const changed = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, a: TEXTS.a, b: 'Open with a number from their industry.' });
    expect(changed.testId).not.toBe(first.testId);

    expect(await intro.getIntroTest(other.tenantId)).toMatchObject({ enabled: false, testId: null });
  });

  it('with the test off, the first email is written and logged exactly as before', async () => {
    const o = await tenant();
    const [e] = await enrolled(o, 1);
    expect((await processEnrollment(e.id, NOW)).outcome).toBe('sent');
    expect(written[0].introApproach).toBeUndefined();
    const sent = await prisma.aiRepEvent.findFirst({ where: { tenantId: o.tenantId, type: 'EMAIL_SENT' } });
    expect(sent.metadata).toEqual({ step: 1, subject: 'Hello' });
    expect(await prisma.aiRepEnrollment.findUnique({ where: { id: e.id } })).toMatchObject({ introVariant: null, introTestId: null });
  });

  it('splits new leads evenly through the engine and records the version on the send; the second email has none', async () => {
    const o = await tenant();
    const cfg = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS }, new Date('2026-12-01T00:00:00Z'));
    const list = await enrolled(o, 6);
    for (const e of list) expect((await processEnrollment(e.id, NOW)).outcome).toBe('sent');
    const rows = await prisma.aiRepEnrollment.findMany({ where: { tenantId: o.tenantId } });
    expect(rows.filter((r: any) => r.introVariant === 'A')).toHaveLength(3);
    expect(rows.filter((r: any) => r.introVariant === 'B')).toHaveLength(3);
    expect(rows.every((r: any) => r.introTestId === cfg.testId)).toBe(true);
    // The writer got the matching text for each lead.
    expect(written.map((w) => w.introApproach).sort()).toEqual([TEXTS.a, TEXTS.a, TEXTS.a, TEXTS.b, TEXTS.b, TEXTS.b].sort());
    const sends = await prisma.aiRepEvent.findMany({ where: { tenantId: o.tenantId, type: 'EMAIL_SENT' } });
    for (const s of sends) {
      const row = rows.find((r: any) => r.id === s.enrollmentId);
      expect(s.metadata).toMatchObject({ step: 1, introVariant: row.introVariant, introTestId: cfg.testId });
    }

    // The second email of a lead is written without an intro version.
    written.length = 0;
    await prisma.aiRepEnrollment.update({ where: { id: list[0].id }, data: { nextActionAt: new Date('2026-12-01T00:00:00Z') } });
    expect((await processEnrollment(list[0].id, NOW)).outcome).toBe('sent');
    expect(written[0].introApproach).toBeUndefined();
    const second = await prisma.aiRepEvent.findFirst({ where: { tenantId: o.tenantId, enrollmentId: list[0].id, type: 'EMAIL_SENT', metadata: { path: ['step'], equals: 2 } } });
    expect(second.metadata.introVariant).toBeUndefined();

    const report = await getResults(o.tenantId, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    expect(report.introTest.variants.map((v: any) => v.sends)).toEqual([3, 3]);
  });

  it('approve first: the version is kept on the draft and written on the send when the owner approves', async () => {
    const o = await tenant({ mode: 'APPROVE_FIRST' });
    const cfg = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS });
    const [e] = await enrolled(o, 1);
    expect((await processEnrollment(e.id, NOW)).outcome).toBe('draft_ready');
    const row = await prisma.aiRepEnrollment.findUnique({ where: { id: e.id } });
    expect(row).toMatchObject({ status: 'PENDING_APPROVAL', introTestId: cfg.testId });
    expect(['A', 'B']).toContain(row.introVariant);
    const draft = await prisma.aiRepEvent.findFirst({ where: { tenantId: o.tenantId, type: 'DRAFT_READY' } });
    expect(draft.metadata).toMatchObject({ introVariant: row.introVariant, introTestId: cfg.testId });

    const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
    await aiRepService.approve(o.tenantId, e.id, undefined, { userId: o.userId });
    const sent = await prisma.aiRepEvent.findFirst({ where: { tenantId: o.tenantId, type: 'EMAIL_SENT' } });
    expect(sent.metadata).toMatchObject({ step: 1, introVariant: row.introVariant, introTestId: cfg.testId });
  });

  it('counts sends and replies per version for the current test only, and needs 100 sends each before a pick', async () => {
    const o = await tenant();
    const other = await tenant();
    const cfg = await intro.saveIntroTest(o.tenantId, o.userId, { enabled: true, ...TEXTS }, new Date('2026-11-01T00:00:00Z'));
    const list = await enrolled(o, 6);
    const at = (day: number, h = 15) => new Date(Date.UTC(2026, 10, day, h));
    const sent = (e: any, v: string, day: number, testId = cfg.testId) => event(o, e, 'EMAIL_SENT', at(day), { step: 1, introVariant: v, introTestId: testId });
    // A: three sends; one real reply, one reply that is only an away message, one with no reply.
    await sent(list[0], 'A', 2);
    await event(o, list[0], 'REPLY_RECEIVED', at(3), { category: 'interested' });
    await sent(list[1], 'A', 2);
    await event(o, list[1], 'REPLY_RECEIVED', at(3), { category: 'out_of_office' });
    await sent(list[2], 'A', 2);
    // B: two sends, both replied (one not interested); a reply before the send or after a re-enrolment is not counted.
    await event(o, list[3], 'REPLY_RECEIVED', at(1), { category: 'interested' });
    await sent(list[3], 'B', 2);
    await event(o, list[3], 'REPLY_RECEIVED', at(4), { category: 'not_interested' });
    await sent(list[4], 'B', 2);
    await event(o, list[4], 'REPLY_RECEIVED', at(4), { category: 'meeting_request' });
    await sent(list[5], 'B', 2);
    await event(o, list[5], 'ENROLLED', at(5));
    await event(o, list[5], 'REPLY_RECEIVED', at(6), { category: 'interested' });
    // An older test and another tenant are never counted.
    await sent(list[2], 'B', 3, 'an-old-test');
    const [x] = await enrolled(other, 1);
    await prisma.aiRepEvent.create({ data: { tenantId: other.tenantId, enrollmentId: x.id, leadId: x.leadId, type: 'EMAIL_SENT', summary: 's', metadata: { step: 1, introVariant: 'A', introTestId: cfg.testId }, createdAt: at(2) } });

    const stats = await intro.introSendStats(o.tenantId, cfg.testId, cfg.startedAt);
    expect(stats).toEqual({ A: { sends: 3, replied: 1, positive: 1 }, B: { sends: 3, replied: 2, positive: 1 } });

    const report = await getResults(o.tenantId, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    expect(report.introTest).toMatchObject({ enabled: true, testing: true, minimumSends: 100, ready: false, leader: null, canPick: false });
    expect(report.introTest.variants[1]).toMatchObject({ variant: 'B', text: TEXTS.b, sends: 3, replied: 2, replyRate: 0.6667 });

    // No pick before 100 sends each.
    await expect(intro.pickIntroWinner(o.tenantId, o.userId, { variant: 'B' })).rejects.toThrow(/at least 100 sends/);

    // 100 sends each: B leads; still nothing is applied until the owner picks.
    const bulk = [];
    for (let i = 0; i < 97; i++) {
      bulk.push({ tenantId: o.tenantId, enrollmentId: list[0].id, leadId: list[0].leadId, type: 'EMAIL_SENT', summary: 's', metadata: { step: 1, introVariant: 'A', introTestId: cfg.testId }, createdAt: at(10) });
      bulk.push({ tenantId: o.tenantId, enrollmentId: list[1].id, leadId: list[1].leadId, type: 'EMAIL_SENT', summary: 's', metadata: { step: 1, introVariant: 'B', introTestId: cfg.testId }, createdAt: at(10) });
    }
    await prisma.aiRepEvent.createMany({ data: bulk });
    const ready = await getResults(o.tenantId, {}, NOW);
    expect(ready.introTest.variants.map((v: any) => v.sends)).toEqual([100, 100]);
    expect(ready.introTest).toMatchObject({ ready: true, canPick: true, winner: null });
    expect(ready.introTest.leader).not.toBeNull();
    expect(await intro.introForFirstEmail({ tenantId: o.tenantId })).toMatchObject({ testId: cfg.testId });

    const picked = await intro.pickIntroWinner(o.tenantId, o.userId, { variant: 'B' });
    expect(picked).toMatchObject({ winner: 'B', pickedByUserId: o.userId });
    expect(await intro.introForFirstEmail({ tenantId: o.tenantId })).toEqual({ variant: 'B', text: TEXTS.b, testId: null });
    expect((await getResults(o.tenantId, {}, NOW)).introTest).toMatchObject({ testing: false, winner: 'B', canPick: false });
    // Clearing the pick resumes the split; the other tenant was never touched.
    expect((await intro.pickIntroWinner(o.tenantId, o.userId, { variant: null })).winner).toBeNull();
    expect(await intro.getIntroTest(other.tenantId)).toMatchObject({ enabled: false });
  });
});
