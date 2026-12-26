const db: Record<string, any> = {};
const model = (name: string) => {
  db[name] = { groupBy: jest.fn(async () => []), findMany: jest.fn(async () => []), count: jest.fn(async () => 0), aggregate: jest.fn() };
  return db[name];
};
const prisma: Record<string, any> = {};
for (const name of ['employee', 'lead', 'salesCall', 'email', 'calendarEvent', 'task', 'project', 'leadSource', 'invoicePayment']) prisma[name] = model(name);
jest.mock('../../src/config/database', () => ({ prisma }));

import { analyticsRepository } from '../../src/modules/analytics/analytics.repository';

const queries = () => Object.values(db).reduce((sum, m) => sum
  + m.groupBy.mock.calls.length + m.findMany.mock.calls.length + m.count.mock.calls.length + m.aggregate.mock.calls.length, 0);
const rep = (n: number) => ({ id: `rep-${n}`, user: { firstName: 'Rep', lastName: String(n), email: `rep${n}@example.test` } });

describe('analytics reads the whole team at once', () => {
  it('uses the same number of queries for 2 reps and for 200', async () => {
    db.employee.findMany.mockResolvedValueOnce([rep(1), rep(2)]);
    await analyticsRepository.getSalesRepPerformance('tenant-1');
    const small = queries();
    jest.clearAllMocks();
    db.employee.findMany.mockResolvedValueOnce(Array.from({ length: 200 }, (_, n) => rep(n)));
    const rows = await analyticsRepository.getSalesRepPerformance('tenant-1');
    expect(rows).toHaveLength(200);
    expect(queries()).toBe(small);
    expect(small).toBeLessThanOrEqual(9);
  });

  it('gives each rep their own numbers and counts a shared deal once for each person', async () => {
    db.employee.findMany.mockResolvedValueOnce([rep(1), rep(2), rep(3)]);
    db.lead.groupBy
      .mockResolvedValueOnce([{ assignedToId: 'rep-1', _count: 4 }])
      .mockResolvedValueOnce([{ assignedToId: 'rep-1', _count: 1 }]);
    db.salesCall.groupBy.mockResolvedValueOnce([{ callerId: 'rep-2', _count: 7 }]);
    db.project.findMany.mockResolvedValueOnce([
      { salesRepId: 'rep-1', dealOwnerId: 'rep-1', dealStatus: 'Won', status: 'IN_PROGRESS', dealValue: 100 },
      { salesRepId: 'rep-1', dealOwnerId: 'rep-2', dealStatus: 'Won', status: 'IN_PROGRESS', dealValue: 50 },
      { salesRepId: null, dealOwnerId: 'rep-2', dealStatus: 'Lost', status: 'CANCELLED', dealValue: 10 },
    ]);
    const rows = await analyticsRepository.getSalesRepPerformance('tenant-1');
    expect(rows.map((row) => row.id)).toEqual(['rep-1', 'rep-2', 'rep-3']);
    expect(rows[0]).toMatchObject({ leadsAssigned: 4, qualifiedLeads: 1, calls: 0, dealsWon: 2, dealsLost: 0, revenueClosed: 150, winRate: 100 });
    expect(rows[1]).toMatchObject({ leadsAssigned: 0, calls: 7, dealsWon: 1, dealsLost: 1, revenueClosed: 50, winRate: 50 });
    expect(rows[2]).toMatchObject({ leadsAssigned: 0, calls: 0, dealsWon: 0, revenueClosed: 0, winRate: 0 });
  });

  it('reads monthly revenue with one query and puts payments in the right month', async () => {
    const now = new Date();
    db.invoicePayment.groupBy.mockResolvedValueOnce([
      { paymentDate: new Date(now.getFullYear(), now.getMonth(), 1), _sum: { amount: 10.1 } },
      { paymentDate: new Date(now.getFullYear(), now.getMonth(), 1, 8), _sum: { amount: 5.2 } },
      { paymentDate: new Date(now.getFullYear(), now.getMonth() - 5, 3), _sum: { amount: 7 } },
    ]);
    const months = await analyticsRepository.getMonthlyRevenueTrend('tenant-1');
    expect(db.invoicePayment.groupBy).toHaveBeenCalledTimes(1);
    expect(months.map((m) => m.revenue)).toEqual([7, 0, 0, 0, 0, 15.3]);
  });

  it('uses the same number of queries for any number of lead sources', async () => {
    db.leadSource.findMany.mockResolvedValueOnce(Array.from({ length: 50 }, (_, n) => ({ id: `s-${n}`, name: `Source ${n}` })));
    db.lead.groupBy
      .mockResolvedValueOnce([{ leadSourceId: 's-3', _count: 10 }])
      .mockResolvedValueOnce([{ leadSourceId: 's-3', _count: 1 }]);
    db.project.findMany.mockResolvedValueOnce([{ sourceId: 's-3', dealValue: 20 }, { sourceId: 's-3', dealValue: 5 }]);
    const rows = await analyticsRepository.getSalesSourcePerformance('tenant-1');
    expect(queries()).toBeLessThanOrEqual(5);
    expect(rows[0]).toMatchObject({ sourceId: 's-3', leads: 10, qualified: 1, conversionRate: 10, revenue: 25, lowConversion: true });
  });
});
