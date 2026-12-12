// Phase 4 D1: best time to call. The hour choice (minimum samples, calling hours, the missed hour), the retry time,
// the per-tenant cache, and the missed-call retry in countAttempt (setting off, not enough data, enough data).
const queryRaw = jest.fn();
const save = jest.fn();
const logEvent = jest.fn();

jest.mock('../../src/config/database', () => ({
  prisma: {
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
    tenantSettings: { findUnique: async () => ({ timezone: 'America/Toronto' }) },
  },
}));
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-rep/ai-rep.actions', () => ({
  save: (...a: unknown[]) => save(...a),
  createOwnerTask: jest.fn(),
  handOver: jest.fn(),
  stopEnrollment: jest.fn(),
  leadName: () => 'Ana',
}));
jest.mock('../../src/modules/ai-rep/ai-rep.events', () => ({ logEvent: (...a: unknown[]) => logEvent(...a) }));
jest.mock('../../src/modules/ai-rep/ai-rep.settings', () => ({ getSettings: jest.fn() }));
jest.mock('../../src/modules/ai-rep/voice/voice-connection', () => ({ getVoiceClient: jest.fn() }));

import {
  BEST_TIME_MIN_ANSWERED,
  BEST_TIME_MIN_PLACED_PER_HOUR,
  bestRetryHour,
  cachedAnswerStats,
  clearBestTimeCache,
  HourStats,
  pickBestHour,
  rankHours,
  retryAtHour,
} from '../../src/modules/ai-rep/ai-rep.best-time';
import { countAttempt } from '../../src/modules/ai-rep/ai-rep.call-results';

const TZ = 'America/Toronto';
const WINDOW = { callStart: '09:30', callEnd: '17:30' };
const NOW = new Date('2026-12-09T15:00:00Z'); // Wednesday 10:00 Toronto
const STARTED = new Date('2026-12-09T14:55:00Z'); // Wednesday 09:55 Toronto

const stats = (hours: Array<[number, number, number]>): HourStats => {
  const list = hours.map(([hour, placed, answered]) => ({ hour, placed, answered }));
  return { placed: list.reduce((s, h) => s + h.placed, 0), answered: list.reduce((s, h) => s + h.answered, 0), hours: list };
};
/** 60 answered calls: 10:00 40% of 50, 14:00 60% of 50 (the best), 16:00 0% of 20, and one 100% hour with too few calls. */
const enough = () => stats([[10, 50, 20], [14, 50, 30], [16, 20, 0], [11, BEST_TIME_MIN_PLACED_PER_HOUR - 1, BEST_TIME_MIN_PLACED_PER_HOUR - 1]]);
const rows = (s: HourStats) => s.hours.map((h) => ({ hour: h.hour, placed: BigInt(h.placed), answered: BigInt(h.answered) }));

beforeEach(() => {
  for (const fn of [queryRaw, save, logEvent]) fn.mockReset();
  save.mockResolvedValue(undefined);
  logEvent.mockResolvedValue({});
  clearBestTimeCache();
});

describe('choosing the hour', () => {
  it('needs at least 50 answered calls', () => {
    const thin = stats([[14, 100, BEST_TIME_MIN_ANSWERED - 1]]);
    expect(pickBestHour(thin, WINDOW, null)).toBeNull();
    expect(pickBestHour(stats([[14, 100, BEST_TIME_MIN_ANSWERED]]), WINDOW, null)).toMatchObject({ hour: 14, answerRate: 0.5 });
  });

  it('picks the highest answer rate among hours with enough calls (one lucky hour never decides)', () => {
    expect(pickBestHour(enough(), WINDOW, null)).toMatchObject({ hour: 14, placed: 50, answered: 30 });
    expect(rankHours(enough()).map((h) => h.hour)).toEqual([14, 10, 16]);
  });

  it('only hours that overlap the calling hours', () => {
    expect(pickBestHour(enough(), { callStart: '09:00', callEnd: '13:00' }, null)).toMatchObject({ hour: 10 });
    expect(rankHours(enough(), { callStart: '09:30', callEnd: '10:15' }).map((h) => h.hour)).toEqual([10]);
    expect(pickBestHour(enough(), { callStart: '18:00', callEnd: '20:00' }, null)).toBeNull();
  });

  it('ties go to more calls, then the earlier hour', () => {
    expect(pickBestHour(stats([[15, 40, 20], [10, 60, 30]]), WINDOW, null)?.hour).toBe(10);
    expect(pickBestHour(stats([[15, 60, 30], [10, 60, 30]]), WINDOW, null)?.hour).toBe(10);
  });

  it('does not call again at the hour the lead just missed when there is another good hour', () => {
    expect(pickBestHour(enough(), WINDOW, 14)?.hour).toBe(10);
    expect(pickBestHour(stats([[14, 100, 60]]), WINDOW, 14)?.hour).toBe(14);
  });
});

describe('the retry time', () => {
  it('is the next working day at the chosen hour, in the lead zone', () => {
    const at = retryAtHour(STARTED, 14, { ...WINDOW, callDays: [1, 2, 3, 4, 5] }, TZ, NOW);
    expect(at.toISOString()).toBe('2026-12-10T19:00:00.000Z'); // Thursday 14:00 Toronto
  });

  it('never before the calling hours start, and skips days without calls', () => {
    const friday = new Date('2026-12-11T15:00:00Z');
    const at = retryAtHour(friday, 9, { ...WINDOW, callDays: [1, 2, 3, 4, 5] }, TZ, friday);
    expect(at.toISOString()).toBe('2026-12-14T14:30:00.000Z'); // Monday 09:30 Toronto
  });
});

describe('per tenant data', () => {
  it('counts one tenant only, once per 10 minutes', async () => {
    queryRaw.mockResolvedValue(rows(enough()));
    const a = await cachedAnswerStats('tenant-a', NOW);
    await cachedAnswerStats('tenant-a', new Date(NOW.getTime() + 60_000));
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(a.answered).toBe(59);
    const sql = queryRaw.mock.calls[0][0];
    expect(sql.values).toContain('tenant-a');
    await cachedAnswerStats('tenant-b', NOW);
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(queryRaw.mock.calls[1][0].values).toContain('tenant-b');
    expect(queryRaw.mock.calls[1][0].values).not.toContain('tenant-a');
  });

  it('does not query when the setting is off, and falls back when the count fails', async () => {
    expect(await bestRetryHour('t1', { ...WINDOW, callDays: [1, 2, 3, 4, 5], bestCallTimeEnabled: false }, STARTED, TZ, NOW)).toBeNull();
    expect(queryRaw).not.toHaveBeenCalled();
    queryRaw.mockRejectedValue(new Error('db down'));
    expect(await bestRetryHour('t1', { ...WINDOW, callDays: [1, 2, 3, 4, 5], bestCallTimeEnabled: true }, STARTED, TZ, NOW)).toBeNull();
  });
});

describe('a missed call is retried (countAttempt)', () => {
  const settings = (over: Record<string, unknown> = {}) =>
    ({ ...WINDOW, callDays: [1, 2, 3, 4, 5], maxCallAttempts: 3, bestCallTimeEnabled: true, plan: null, emailSteps: 4, stepGapDays: [0, 3, 7, 12], ...over }) as never;
  const enrollment = { id: 'en1', tenantId: 't1', callAttempts: 0 } as never;
  const call = (status: string) => ({ id: 'c1', tenantId: 't1', status, startedAt: STARTED }) as never;
  const saved = () => save.mock.calls[0][1];
  const meta = () => logEvent.mock.calls[0][3].metadata;

  it('setting off: morning/afternoon alternation as before (afternoon after a morning miss), no query', async () => {
    await countAttempt(enrollment, call('NO_ANSWER'), settings({ bestCallTimeEnabled: false }), TZ, NOW, 'No answer');
    expect(queryRaw).not.toHaveBeenCalled();
    expect(saved().nextActionAt.toISOString()).toBe('2026-12-10T18:30:00.000Z'); // Thursday 13:30 Toronto (midpoint)
    expect(meta()).toMatchObject({ timing: 'ALTERNATE' });
  });

  it('on but fewer than 50 answered calls: the alternation', async () => {
    queryRaw.mockResolvedValue(rows(stats([[14, 100, 49]])));
    await countAttempt(enrollment, call('VOICEMAIL'), settings(), TZ, NOW, 'Voicemail');
    expect(saved().nextActionAt.toISOString()).toBe('2026-12-10T18:30:00.000Z');
    expect(meta()).toMatchObject({ timing: 'ALTERNATE' });
  });

  it('on with enough data: the best hour, said in the event', async () => {
    queryRaw.mockResolvedValue(rows(enough()));
    await countAttempt(enrollment, call('NO_ANSWER'), settings(), TZ, NOW, 'No answer');
    expect(saved().nextActionAt.toISOString()).toBe('2026-12-10T19:00:00.000Z'); // Thursday 14:00 Toronto
    expect(meta()).toMatchObject({ timing: 'BEST_HOUR', bestHour: 14, bestHourAnswerRate: 0.6, bestHourPlaced: 50 });
    expect(logEvent.mock.calls[0][2]).toContain('best time to call: 14:00, 60% of 50 calls answered');
  });

  it('a failed call (not a miss) keeps the alternation and is not tagged', async () => {
    queryRaw.mockResolvedValue(rows(enough()));
    await countAttempt(enrollment, call('FAILED'), settings(), TZ, NOW, 'Failed twice');
    expect(queryRaw).not.toHaveBeenCalled();
    expect(saved().nextActionAt.toISOString()).toBe('2026-12-10T18:30:00.000Z');
    expect(meta().timing).toBeUndefined();
  });
});
