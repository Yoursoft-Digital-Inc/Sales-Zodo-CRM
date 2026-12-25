/**
 * QA 2 (round 7), criterion F3: the two booking DB suites with the machine date at another day, without changing the
 * machine's clock. QA_R7_CLOCK (an ISO date-time) is the pretended machine time; QA_R7_SUITE is "engine" or "qa-a".
 * The JS clock starts there (a suite may then pin it, as it would on any machine), and Prisma's own now() values
 * (createdAt, updatedAt: made outside the JS clock) are filled in from the same pretended time.
 * Skipped unless QA_R7_CLOCK is set, so a normal run does not run the two suites twice.
 */
const at = process.env.QA_R7_CLOCK;

if (!at) {
  it.skip('set QA_R7_CLOCK and QA_R7_SUITE to run the booking suites at another date', () => undefined);
} else {
  const offset = Date.parse(at) - Date.now();
  const RealDate = Date;
  jest.useFakeTimers({ now: new RealDate(RealDate.now() + offset), advanceTimers: true, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });

  /* eslint-disable @typescript-eslint/no-var-requires */
  // Loading the database module reads the configuration, so the public addresses each suite expects are set first.
  const suffix = process.env.QA_R7_SUITE === 'qa-a' ? '-a' : '';
  process.env.PUBLIC_API_URL = `https://api.p4-qa${suffix}.example`;
  process.env.FRONTEND_URL = `https://app.p4-qa${suffix}.example`;
  const { performance } = require('perf_hooks');
  const { Prisma } = require('@prisma/client');
  const { prisma } = require('../../src/config/database');
  const origin = Date.parse(at) - performance.now();
  const machineNow = () => new RealDate(origin + performance.now());

  const stamps = new Map<string, string[]>(
    Prisma.dmmf.datamodel.models.map((m: any) => [m.name, m.fields.filter((f: any) => f.isUpdatedAt || f.default?.name === 'now').map((f: any) => f.name)]),
  );
  const fill = (model: string, data: any) => {
    for (const row of Array.isArray(data) ? data : [data]) {
      if (row) for (const field of stamps.get(model) ?? []) if (row[field] === undefined) row[field] = machineNow();
    }
  };
  prisma.$use(async (params: any, next: any) => {
    if (params.model) {
      if (params.action === 'create' || params.action === 'createMany') fill(params.model, params.args?.data);
      if (params.action === 'upsert') fill(params.model, params.args?.create);
    }
    return next(params);
  });

  describe('the pretended machine date is in force', () => {
    it(`Prisma and the clock are at ${at}`, async () => {
      const id = require('crypto').randomUUID();
      const tenant = await prisma.tenant.create({ data: { id, name: `r7-clock-${id}`, slug: `r7-clock-${id}` } });
      await prisma.tenant.delete({ where: { id } });
      expect(tenant.createdAt.toISOString().slice(0, 10)).toBe(at.slice(0, 10));
    });
  });

  require(process.env.QA_R7_SUITE === 'qa-a' ? './ai-rep-p4-qa-a.db.test' : './ai-rep-p4-engine.db.test');
}
