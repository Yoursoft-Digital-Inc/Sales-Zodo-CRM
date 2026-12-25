// Phase 4 D1: a missed-call result that arrives after the best hour has already passed (the worker was down, or the
// platform reported late) still plans the retry at that hour, on the next calling day, as its event says.
jest.mock('../../src/config/database', () => ({ prisma: {} }));
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));

import { retryAtHour } from '../../src/modules/ai-rep/ai-rep.best-time';

const TZ = 'America/Toronto';
const SETTINGS = { callStart: '09:30', callEnd: '17:30', callDays: [1, 2, 3, 4, 5] };
const WEDNESDAY_0955 = new Date('2026-12-09T14:55:00Z');

describe('the retry time when the result is handled late', () => {
  const at = (now: string, hour = 14) => retryAtHour(WEDNESDAY_0955, hour, SETTINGS, TZ, new Date(now)).toISOString();

  it('keeps the planned day while its best hour is still ahead', () => {
    expect(at('2026-12-10T14:00:00Z')).toBe('2026-12-10T19:00:00.000Z'); // handled Thursday 09:00
  });

  it('after the best hour of the planned day: the next calling day at the best hour, not the opening time', () => {
    expect(at('2026-12-10T20:00:00Z')).toBe('2026-12-11T19:00:00.000Z'); // handled Thursday 15:00
    expect(at('2026-12-10T19:00:00Z')).toBe('2026-12-11T19:00:00.000Z'); // handled exactly at 14:00
  });

  it('days later: today when the hour is still ahead, and never a day without calls', () => {
    expect(at('2026-12-15T15:00:00Z')).toBe('2026-12-15T19:00:00.000Z'); // handled the next Tuesday 10:00
    expect(at('2026-12-11T20:00:00Z')).toBe('2026-12-14T19:00:00.000Z'); // handled Friday 15:00: Monday
    expect(at('2026-12-12T15:00:00Z')).toBe('2026-12-14T19:00:00.000Z'); // handled Saturday
  });
});
