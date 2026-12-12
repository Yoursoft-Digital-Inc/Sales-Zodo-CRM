/**
 * AI Sales Rep Phase 4 D1: best time to call, on a real database. The answer-rate-by-hour count (lead local time,
 * one tenant only, the last 180 days), the minimum of 50 answered calls, and the Results tab block (data, top hours,
 * retries in the range by timing). Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep best time to call (P4 D1)', () => {
  jest.setTimeout(120_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { answerStatsByHour, clearBestTimeCache } = require('../../src/modules/ai-rep/ai-rep.best-time');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T20:00:00Z');

  afterAll(async () => {
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => clearBestTimeCache());

  /** A tenant in Toronto with one enrolled lead per zone and `calls` = [hour UTC, status, count, days ago]. */
  async function world(calls: Array<[string, string, number, number]>, leadZone: string | null = 'America/Toronto') {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    const t = o.tenantId;
    const lead = await prisma.lead.create({ data: { tenantId: t, firstName: 'B', lastName: 'T', email: `bt-${randomUUID().slice(0, 6)}@rep-qa.invalid`, timezone: leadZone } });
    const e = await prisma.aiRepEnrollment.create({ data: { tenantId: t, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE' } });
    const data: Array<Record<string, unknown>> = [];
    for (const [hhmmUtc, status, count, daysAgo] of calls) {
      for (let i = 0; i < count; i++) {
        const day = new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
        data.push({ tenantId: t, enrollmentId: e.id, leadId: lead.id, idempotencyKey: `k-${randomUUID()}`, toNumber: '+14165550102', status, startedAt: new Date(`${day}T${hhmmUtc}:00Z`) });
      }
    }
    await prisma.aiRepCall.createMany({ data });
    return { o, t, lead, e };
  }

  it('counts by hour in the lead zone, one tenant only, last 180 days', async () => {
    // 19:00Z = 14:00 Toronto; 15:00Z = 10:00 Toronto. FAILED calls and calls older than 180 days are not counted.
    const a = await world([['19:00', 'COMPLETED', 30, 2], ['19:00', 'NO_ANSWER', 20, 3], ['15:00', 'COMPLETED', 25, 4], ['15:00', 'VOICEMAIL', 25, 5], ['15:00', 'FAILED', 9, 5], ['19:00', 'COMPLETED', 40, 200]]);
    const b = await world([['19:00', 'COMPLETED', 7, 2]]);
    const s = await answerStatsByHour(a.t, NOW);
    expect(s).toEqual({ placed: 100, answered: 55, hours: [{ hour: 10, placed: 50, answered: 25 }, { hour: 14, placed: 50, answered: 30 }] });
    expect((await answerStatsByHour(b.t, NOW)).answered).toBe(7);

    // A lead with no zone is counted in the tenant's zone (same rule as the Results tab).
    const c = await world([['19:00', 'COMPLETED', 3, 1]], null);
    expect((await answerStatsByHour(c.t, NOW)).hours).toEqual([{ hour: 14, placed: 3, answered: 3 }]);
  });

  it('the Results tab says off / not enough data / the best hour, and counts retries in the range by timing', async () => {
    const thin = await world([['19:00', 'COMPLETED', 49, 2], ['19:00', 'NO_ANSWER', 10, 2]]);
    const r1 = await getResults(thin.t, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    expect(r1.bestTime).toMatchObject({ enabled: false, minimumAnswered: 50, minimumPerHour: 10, lookbackDays: 180, answeredCalls: 49, ready: false, retries: { bestHour: 0, alternate: 0 } });

    const rich = await world([['19:00', 'COMPLETED', 30, 2], ['19:00', 'NO_ANSWER', 20, 3], ['15:00', 'COMPLETED', 25, 4], ['15:00', 'VOICEMAIL', 25, 5], ['17:00', 'COMPLETED', 5, 1]]);
    await prisma.aiRepSettings.create({ data: { tenantId: rich.t, bestCallTimeEnabled: true } });
    const ev = (timing: string, at: string) =>
      prisma.aiRepEvent.create({ data: { tenantId: rich.t, enrollmentId: rich.e.id, leadId: rich.lead.id, type: 'RESCHEDULED', summary: 'r', channel: 'CALL', metadata: { timing }, createdAt: new Date(at) } });
    await ev('BEST_HOUR', '2026-12-05T15:00:00Z');
    await ev('BEST_HOUR', '2026-12-06T15:00:00Z');
    await ev('ALTERNATE', '2026-12-04T15:00:00Z');
    await ev('BEST_HOUR', '2026-11-20T15:00:00Z'); // outside the range
    // The other tenant's retries never show here.
    await prisma.aiRepEvent.create({ data: { tenantId: thin.t, enrollmentId: thin.e.id, leadId: thin.lead.id, type: 'RESCHEDULED', summary: 'r', channel: 'CALL', metadata: { timing: 'BEST_HOUR' }, createdAt: new Date('2026-12-05T15:00:00Z') } });

    const r2 = await getResults(rich.t, { from: '2026-12-01', to: '2026-12-09' }, NOW);
    expect(r2.bestTime).toMatchObject({ enabled: true, answeredCalls: 60, placedCalls: 105, ready: true, retries: { bestHour: 2, alternate: 1 } });
    // 12:00 (5 of 5) has too few calls; 14:00 answers 60%, 10:00 50%.
    expect(r2.bestTime.topHours).toEqual([{ hour: 14, placed: 50, answered: 30, answerRate: 0.6 }, { hour: 10, placed: 50, answered: 25, answerRate: 0.5 }]);
  });
});
