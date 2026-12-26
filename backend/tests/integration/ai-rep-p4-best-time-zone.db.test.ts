/**
 * AI Sales Rep Phase 4 D1, on a real database: the answer-rate-by-hour count puts each call in the zone the lead would
 * be called in (callTimeZone, else the lead's zone or the business's), for every kind of stored time zone and country.
 * Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep best time to call: the zone of each lead (P4 D1)', () => {
  jest.setTimeout(120_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { answerStatsByHour } = require('../../src/modules/ai-rep/ai-rep.best-time');
  const { callTimeZone, localParts, resolveTimeZone } = require('../../src/modules/ai-rep/ai-rep.guard');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const NOW = new Date('2026-12-09T20:00:00Z');
  const STARTED = new Date('2026-12-07T15:10:00Z');

  afterAll(async () => {
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });

  const CASES: Array<[string | null, string | null]> = [
    [null, null],
    [null, 'United Kingdom'],
    [null, '  united   KINGDOM '],
    [null, 'India'],
    [null, 'Canada'], // several zones: the business zone
    [null, 'Atlantis'],
    ['America/Los_Angeles', 'United Kingdom'], // the lead's own zone wins (not Vancouver: Node and Postgres may carry different rules for it)
    [' Asia/Tokyo ', null],
    ['', 'Singapore'],
    ['Not/AZone', 'New Zealand'],
    ['Not/AZone', null],
    ['EST', 'France'], // not a region name: the country decides
    ['EST', null], // and without a country the stored zone is still used
    ['asia/dubai', 'Ireland'],
    ['asia/dubai', 'Canada'],
  ];

  it('matches the zone a call would be scheduled in', async () => {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    for (const [timezone, country] of CASES) {
      await prisma.aiRepCall.deleteMany({ where: { tenantId: o.tenantId } });
      const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'Z', lastName: 'Q', email: `z-${randomUUID().slice(0, 8)}@rep-qa.invalid`, timezone, country } });
      const e = await prisma.aiRepEnrollment.create({ data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE' } });
      await prisma.aiRepCall.create({
        data: { tenantId: o.tenantId, enrollmentId: e.id, leadId: lead.id, idempotencyKey: `k-${randomUUID()}`, toNumber: '+14165550102', status: 'COMPLETED', startedAt: STARTED },
      });
      const zone = callTimeZone(lead) ?? (await resolveTimeZone(o.tenantId, lead));
      const stats = await answerStatsByHour(o.tenantId, NOW);
      expect({ timezone, country, hours: stats.hours }).toEqual({ timezone, country, hours: [{ hour: localParts(STARTED, zone).hour, placed: 1, answered: 1 }] });
    }
  });
});
