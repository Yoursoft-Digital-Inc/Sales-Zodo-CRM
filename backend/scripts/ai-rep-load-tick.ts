/**
 * AI Sales Rep Phase 4 D6: measure one worker tick with about 5,000 active enrollments.
 *
 * THROWAWAY DATABASE ONLY. Run from backend/:
 *   DATABASE_URL=postgresql://<user>@localhost/<throwaway_db>?host=/tmp AI_REP_WORKER=off AI_DAILY_BRIEFING=off \
 *     npx ts-node --transpile-only -r tsconfig-paths/register scripts/ai-rep-load-tick.ts --yes-throwaway [--enrollments 5000] [--tenants 5] [--keep]
 *
 * Seeds N tenants with the AI Sales Rep switched on (knowledge filled in, sending window all day, every day) and
 * ENROLLMENTS active enrollments shared between them, all due now (the worst case for the worker's reads). Then it times:
 *  - the two candidate reads a tick makes (due work, reply checks), 5 runs each, median;
 *  - one full runTick() (the engine on its batch of 10 + 2);
 *  - one runMessageWakeups() and one runMaintenance().
 * The seeded owners have no mailbox, so the engine pauses each processed lead at the mailbox check: the per-lead work
 * that sends nothing. Removes everything it seeded unless --keep.
 */
import { randomUUID } from 'crypto';
import { performance } from 'perf_hooks';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string, fallback: number) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : fallback;
};

const FORBIDDEN = ['zodo_crm_local', 'zodo_airep_demo', 'zodo_crm', 'zodo_production', 'zodo_prod'];

function databaseName(): string {
  const url = process.env.DATABASE_URL || '';
  const m = /\/\/[^/]*\/([^?]+)/.exec(url);
  return m ? decodeURIComponent(m[1]) : '';
}

async function main() {
  const db = databaseName();
  if (!flag('--yes-throwaway') || !db || FORBIDDEN.includes(db) || !/(build|qa|test|load|tmp|throwaway)/i.test(db)) {
    console.error('Refusing to run: pass --yes-throwaway and point DATABASE_URL at a throwaway database (its name must contain build, qa, test, load, tmp or throwaway).');
    process.exit(2);
  }
  process.env.AI_REP_WORKER = 'off';
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../src/config/database');
  const { runTick, runMessageWakeups, runMaintenance } = require('../src/modules/ai-rep/ai-rep.worker');
  /* eslint-enable @typescript-eslint/no-var-requires */

  const total = value('--enrollments', 5000);
  const tenantCount = value('--tenants', 5);
  const run = randomUUID().slice(0, 6);
  const tenants: Array<{ tenantId: string; userId: string }> = [];
  const t0 = performance.now();

  for (let n = 0; n < tenantCount; n++) {
    const tenantId = randomUUID();
    await prisma.tenant.create({ data: { id: tenantId, name: `load-${run}-${n}`, slug: `load-${run}-${n}` } });
    await prisma.tenantSettings.create({ data: { tenantId, timezone: 'America/Toronto' } }).catch(() => undefined);
    const role = await prisma.role.create({ data: { tenantId, name: 'Owner', isSystemRole: true } });
    const user = await prisma.user.create({ data: { email: `load-${run}-${n}@load.invalid`, passwordHash: 'not-a-real-hash', firstName: 'Load', lastName: `Owner${n}` } });
    await prisma.employee.create({ data: { tenantId, userId: user.id, roleId: role.id } });
    await prisma.aiRepSettings.create({
      data: {
        tenantId,
        enabled: true,
        mode: 'APPROVE_FIRST',
        knowledge: { pitch: 'We fix roofs.', callToAction: 'Book a visit', products: [{ name: 'Roof repair', description: 'Repairs' }] },
        quietStart: '00:00',
        quietEnd: '23:59',
        sendDays: [0, 1, 2, 3, 4, 5, 6],
        maxPerTenantPerDay: 1000,
      },
    });
    tenants.push({ tenantId, userId: user.id });
  }

  const perTenant = Math.ceil(total / tenantCount);
  const due = new Date(Date.now() - 60_000);
  let made = 0;
  for (const t of tenants) {
    const count = Math.min(perTenant, total - made);
    for (let start = 0; start < count; start += 1000) {
      const size = Math.min(1000, count - start);
      const leads = Array.from({ length: size }, (_, i) => ({ id: randomUUID(), tenantId: t.tenantId, firstName: `L${start + i}`, lastName: 'Load', email: `l${start + i}-${run}@load.invalid`, timezone: 'America/Toronto', status: 'NEW' }));
      await prisma.lead.createMany({ data: leads });
      // Spread updatedAt so the "oldest first" order has real work to do.
      await prisma.aiRepEnrollment.createMany({
        data: leads.map((l, i) => ({ tenantId: t.tenantId, leadId: l.id, ownerUserId: t.userId, status: 'ACTIVE', nextActionType: 'EMAIL', nextActionAt: due, updatedAt: new Date(due.getTime() - (start + i) * 1000) })),
      });
    }
    made += count;
  }
  const seedSeconds = (performance.now() - t0) / 1000;
  const active = await prisma.aiRepEnrollment.count({ where: { status: 'ACTIVE' } });

  // The two candidate reads of a tick, exactly as the worker writes them.
  const now = new Date();
  const leaseFree = [{ leaseUntil: null }, { leaseUntil: { lte: now } }];
  const select = { id: true, tenantId: true, updatedAt: true };
  const time = async (work: () => Promise<unknown>) => {
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const s = performance.now();
      await work();
      runs.push(performance.now() - s);
    }
    return Math.round(runs.sort((a, b) => a - b)[2] * 10) / 10;
  };
  const dueRead = await time(() => prisma.aiRepEnrollment.findMany({ where: { status: 'ACTIVE', nextActionAt: { lte: now }, OR: leaseFree }, orderBy: { updatedAt: 'asc' }, take: 10, select }));
  const replyRead = await time(() =>
    prisma.aiRepEnrollment.findMany({
      where: {
        status: { in: ['ACTIVE', 'PENDING_APPROVAL', 'WAITING_HUMAN', 'PAUSED'] },
        AND: [{ OR: leaseFree }, { updatedAt: { lte: new Date(now.getTime() - 300_000) } }, { OR: [{ status: { not: 'ACTIVE' } }, { nextActionAt: null }, { nextActionAt: { gt: now } }] }],
      },
      orderBy: { updatedAt: 'asc' },
      take: 10,
      select,
    }),
  );

  let s = performance.now();
  const processed = await runTick();
  const tickMs = performance.now() - s;
  s = performance.now();
  await runMessageWakeups();
  const wakeMs = performance.now() - s;
  s = performance.now();
  await runMaintenance();
  const maintMs = performance.now() - s;
  // A second tick: the first batch is now paused, the next 10 are due.
  s = performance.now();
  const processed2 = await runTick();
  const tick2Ms = performance.now() - s;

  const statuses = await prisma.aiRepEnrollment.groupBy({ by: ['status'], where: { tenantId: { in: tenants.map((t) => t.tenantId) } }, _count: { _all: true } });

  const result = {
    database: db,
    seeded: { tenants: tenantCount, enrollments: made, activeInDatabase: active, seedSeconds: Math.round(seedSeconds * 10) / 10 },
    candidateReadsMs: { dueWork: dueRead, replyChecks: replyRead },
    tick1: { seconds: Math.round(tickMs) / 1000, processed },
    tick2: { seconds: Math.round(tick2Ms) / 1000, processed: processed2 },
    messageWakeupsSeconds: Math.round(wakeMs) / 1000,
    maintenanceSeconds: Math.round(maintMs) / 1000,
    statusesAfter: Object.fromEntries(statuses.map((g: any) => [g.status, g._count._all])),
  };
  console.log(JSON.stringify(result, null, 2));

  if (!flag('--keep')) {
    for (const t of tenants) {
      const where = { tenantId: t.tenantId };
      await prisma.aiRepEvent.deleteMany({ where });
      await prisma.aiRepEnrollment.deleteMany({ where });
      await prisma.leadActivity.deleteMany({ where: { lead: { tenantId: t.tenantId } } });
      await prisma.notification?.deleteMany({ where }).catch(() => undefined);
      await prisma.auditLog?.deleteMany({ where }).catch(() => undefined);
      await prisma.lead.deleteMany({ where });
      await prisma.aiRepSettings.deleteMany({ where });
      await prisma.employee.deleteMany({ where });
      await prisma.role.deleteMany({ where });
      await prisma.user.deleteMany({ where: { id: t.userId } });
      await prisma.tenantSettings.deleteMany({ where });
      await prisma.tenant.deleteMany({ where: { id: t.tenantId } }).catch(() => undefined);
    }
  }
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
