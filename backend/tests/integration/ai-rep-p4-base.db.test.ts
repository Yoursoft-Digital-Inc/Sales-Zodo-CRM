/**
 * AI Sales Rep Phase 4, the shared base for D4 and D5: the hooks are called where promised, the re-engagement start is
 * conditional, the new settings and gap routes validate, and the report counts only the current run (R14). Only the
 * model, the mail transport and the guard's verdict are stubbed. Runs only when AI_REP_QA_DATABASE_URL equals
 * DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  countTokens: jest.fn(async () => undefined),
  openai: () => {
    throw new Error('no model');
  },
}));
const written: any[] = [];
jest.mock('../../src/modules/sales-ai/write-email.service', () => ({
  writeEmailService: {
    write: jest.fn(async (_t: string, _u: string, _x: unknown, input: any) => {
      written.push(input);
      return { subject: 'Hello', bodyText: 'Body', bodyHtml: '<p>Body</p>' };
    }),
  },
}));
jest.mock('../../src/modules/emails/emails.service', () => ({ emailsService: { sendEmail: jest.fn(async () => ({ id: undefined })) } }));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
}));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep P4 shared base for D4 and D5', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const reengage = require('../../src/modules/ai-rep/ai-rep.reengage');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
  const { updateSettings } = require('../../src/modules/ai-rep/ai-rep.settings');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  const { gapsController } = require('../../src/modules/ai-rep/ai-rep.gaps.controller');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T15:00:00Z');

  afterAll(async () => {
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    written.length = 0;
    jest.restoreAllMocks();
  });

  async function tenant(settings: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: {
        tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', sendDays: [0, 1, 2, 3, 4, 5, 6],
        knowledge: { pitch: 'We build CRMs', callToAction: 'a call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] }, ...settings,
      },
    });
    return o;
  }
  async function person(o: SeededOwner, data: Record<string, unknown> = {}) {
    const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'B', lastName: 'Lead', email: `b-${randomUUID().slice(0, 8)}@base-qa.invalid`, assignedToId: o.employeeId } });
    const e = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE', product: 'Zodo CRM', nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-01T00:00:00Z'), startedAt: new Date('2026-11-01T00:00:00Z'), ...data },
    });
    return { lead, e };
  }
  const row = (id: string) => prisma.aiRepEnrollment.findUnique({ where: { id } });
  const events = (enrollmentId: string, type: string) => prisma.aiRepEvent.findMany({ where: { enrollmentId, type }, orderBy: { createdAt: 'asc' } });

  it('records stopPromise only for the normal final note', async () => {
    const o = await tenant({ emailSteps: 2, stepGapDays: [0, 3] });
    const first = await person(o);
    const last = await person(o, { step: 1 });
    await processEnrollment(first.e.id, NOW);
    await processEnrollment(last.e.id, NOW);
    expect((await events(first.e.id, 'EMAIL_SENT'))[0].metadata.stopPromise).toBe(false);
    expect((await events(last.e.id, 'EMAIL_SENT'))[0].metadata.stopPromise).toBe(true);

    jest.spyOn(reengage, 'reengageInstruction').mockReturnValue('Say this is my last email for now.');
    const other = await person(o, { step: 1 });
    await processEnrollment(other.e.id, NOW);
    expect(written[written.length - 1].instruction).toContain('last email for now');
    expect((await events(other.e.id, 'EMAIL_SENT'))[0].metadata.stopPromise).toBe(false);
  });

  it('asks the hook when a run ends and saves its answer with the ending', async () => {
    const o = await tenant({ emailSteps: 1, stepGapDays: [0] });
    const p = await person(o, { step: 1 });
    jest.spyOn(reengage, 'reengageAllowedAfterRun').mockResolvedValue(true);
    expect((await processEnrollment(p.e.id, NOW)).outcome).toBe('completed');
    expect(await row(p.e.id)).toMatchObject({ status: 'COMPLETED', outcome: 'NO_RESPONSE', reengageAllowed: true });
  });

  it('starts a lead again once, only when allowed, and a manual re-add clears the permission but not the date', async () => {
    const o = await tenant({ reengageEnabled: true });
    const p = await person(o, { status: 'COMPLETED', outcome: 'NO_RESPONSE', reengageAllowed: true, endedAt: new Date('2026-11-05T00:00:00Z'), step: 4 });
    const no = await person(o, { status: 'COMPLETED', outcome: 'NO_RESPONSE', step: 4 });
    const opts = { userId: null, system: true, reengage: true };
    await expect(aiRepService.enroll(o.tenantId, [p.lead.id], { userId: o.userId, reengage: true })).rejects.toThrow(/system/);
    expect((await aiRepService.enroll(o.tenantId, [no.lead.id], opts))[0]).toMatchObject({ enrolled: false, reason: 'Lead cannot be re-engaged' });

    const both = await Promise.all([aiRepService.enroll(o.tenantId, [p.lead.id], opts), aiRepService.enroll(o.tenantId, [p.lead.id], opts)]);
    expect(both.map((r: any) => r[0].enrolled).sort()).toEqual([false, true]);
    const started = await row(p.e.id);
    expect(started).toMatchObject({ status: 'ACTIVE', step: 0, reengageAllowed: false, outcome: null });
    expect(started.reengagedAt.getTime()).toBe(started.startedAt.getTime());
    const enrolled = await events(p.e.id, 'ENROLLED');
    expect(enrolled).toHaveLength(1);
    expect(enrolled[0]).toMatchObject({ summary: expect.stringContaining('again after a quiet period'), metadata: expect.objectContaining({ reengaged: true }) });

    await prisma.aiRepEnrollment.update({ where: { id: p.e.id }, data: { status: 'STOPPED', reengageAllowed: true } });
    expect((await aiRepService.enroll(o.tenantId, [p.lead.id], { userId: o.userId }))[0].enrolled).toBe(true);
    expect(await row(p.e.id)).toMatchObject({ reengageAllowed: false, reengagedAt: started.reengagedAt });
    await prisma.aiRepSettings.update({ where: { tenantId: o.tenantId }, data: { reengageEnabled: false } });
    expect((await aiRepService.enroll(o.tenantId, [no.lead.id], opts))[0].reason).toBe('Re-engagement is switched off');
  });

  it('a re-engaged run is blocked by the hook before a planned contact, and gets no intro test version', async () => {
    const o = await tenant();
    const p = await person(o);
    jest.spyOn(reengage, 'isReengagedRun').mockReturnValue(true);
    const blocked = jest.spyOn(reengage, 'reengageBlockedNow').mockResolvedValue('The lead moved on');
    expect(await processEnrollment(p.e.id, NOW)).toMatchObject({ outcome: 'blocked', detail: 'The lead moved on' });
    expect(written).toHaveLength(0);
    expect(await row(p.e.id)).toMatchObject({ status: 'STOPPED', outcome: null });

    blocked.mockResolvedValue(null);
    await prisma.aiRepSettings.update({ where: { tenantId: o.tenantId }, data: { introTest: { enabled: true, a: 'OPEN-A', b: 'OPEN-B', testId: randomUUID(), startedAt: null, winner: null } } });
    const q = await person(o);
    expect((await processEnrollment(q.e.id, NOW)).outcome).toBe('sent');
    expect(written[0].instruction).not.toContain('intro_approach');
    expect((await row(q.e.id)).introVariant).toBeNull();
    const list = await aiRepService.list(o.tenantId, {}, { userId: o.userId });
    expect(list.items.every((i: any) => i.reengaged === true)).toBe(true);
  });

  it('a repeated subject is handed to a person with the draft, and nothing is sent', async () => {
    const o = await tenant();
    const p = await person(o, { step: 1 });
    jest.spyOn(reengage, 'writeReengageEmail').mockImplementation(async (_e: unknown, write: any) => ({ email: await write('Use another subject.'), repeatedSubject: true }));
    expect(await processEnrollment(p.e.id, NOW)).toMatchObject({ outcome: 'waiting', detail: 'handover' });
    expect(written[0].instruction).toContain('Use another subject.');
    expect(await row(p.e.id)).toMatchObject({ status: 'WAITING_HUMAN', step: 1, pendingDraft: expect.objectContaining({ kind: 'STEP', subject: 'Hello' }) });
    expect(await events(p.e.id, 'EMAIL_SENT')).toHaveLength(0);
  });

  it('the new settings are off by default, bounded, and saved', async () => {
    const o = await tenant();
    expect(await prisma.aiRepSettings.findUnique({ where: { tenantId: o.tenantId } })).toMatchObject({ reengageEnabled: false, reengageAfterDays: 60, knowledgeGapsEnabled: false });
    for (const bad of [29, 366, 60.5]) await expect(updateSettings(o.tenantId, o.userId, { reengageAfterDays: bad })).rejects.toThrow();
    expect(await updateSettings(o.tenantId, o.userId, { reengageEnabled: true, reengageAfterDays: 30, knowledgeGapsEnabled: true })).toMatchObject({ reengageEnabled: true, reengageAfterDays: 30, knowledgeGapsEnabled: true });
  });

  it('gap routes: owner or admin only, validated; the report carries both new blocks', async () => {
    const o = await tenant();
    const call = (handler: string, req: Record<string, unknown>) =>
      new Promise<{ data?: any; error?: any }>((resolve) => {
        gapsController[handler](
          { user: { userId: o.userId }, context: { tenantId: o.tenantId }, tenant: { id: o.tenantId, settings: { enabledModules: ['ai-assistant'] } }, dataAccess: { hasFullAccess: true }, permissions: ['sales_assistant.view'], params: {}, query: {}, body: {}, ...req },
          { json: (b: any) => resolve({ data: b.data }) },
          (error: unknown) => resolve({ error }),
        );
      });
    const admin = { employee: { id: o.employeeId, role: { isSystemRole: true, name: 'Owner' } } };
    const rep = { employee: { id: o.employeeId, role: { isSystemRole: true, name: 'Sales Rep' } } };
    for (const h of ['list', 'answer', 'dismiss', 'restore']) expect((await call(h, rep)).error.statusCode).toBe(403);
    expect((await call('list', admin)).data).toEqual({ enabled: false, items: [], total: 0 });
    expect((await call('list', { ...admin, query: { status: 'NOPE' } })).error.statusCode).toBe(400);
    expect((await call('answer', { ...admin, params: { id: randomUUID() }, body: { question: 'Q', answer: '' } })).error.statusCode).toBe(400);
    expect((await call('answer', { ...admin, params: { id: randomUUID() }, body: { question: 'Q', answer: 'A' } })).error.statusCode).toBe(404);
    expect((await call('dismiss', { ...admin, params: { id: 'x' } })).error.statusCode).toBe(400);
    const report = await getResults(o.tenantId, {}, NOW);
    expect(report.reengage).toEqual({ enabled: false, reengaged: 0, firstEmails: 0, replied: 0, interested: 0, meetings: 0, waiting: 0 });
    expect(report.gaps).toEqual({ enabled: false, measured: false, handovers: null, questions: null, leads: null, openNow: null, answered: null, top: [] });
  });

  it('R14: the funnel and the steps count only the current run', async () => {
    const o = await tenant();
    const p = await person(o, { startedAt: new Date('2026-12-05T00:00:00Z') });
    const ev = (type: string, at: string) => prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: p.e.id, leadId: p.lead.id, type, summary: 's', channel: 'EMAIL', createdAt: new Date(at) } });
    await ev('EMAIL_SENT', '2026-11-02T00:00:00Z');
    await ev('EMAIL_SENT', '2026-11-05T00:00:00Z');
    await ev('REPLY_RECEIVED', '2026-11-06T00:00:00Z');
    const report = async () => getResults(o.tenantId, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    const count = (r: any, key: string) => r.funnel.stages.find((s: any) => s.key === key).count;
    let r = await report();
    expect([count(r, 'enrolled'), count(r, 'contacted'), count(r, 'replied')]).toEqual([1, 0, 0]);
    expect(r.products[0]).toMatchObject({ enrolled: 1, contacted: 0, replied: 0 });
    expect(r.steps).toEqual([]);
    await ev('EMAIL_SENT', '2026-12-06T00:00:00Z');
    r = await report();
    expect([count(r, 'contacted'), count(r, 'replied')]).toEqual([1, 0]);
    expect(r.steps).toEqual([{ channel: 'EMAIL', step: 1, sent: 1, replies: 0, replyRate: 0 }]);
  });
});
