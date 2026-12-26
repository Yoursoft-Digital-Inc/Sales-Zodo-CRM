// Phase 4 D1: best time to call.
//
// After a lead misses a call (no answer, busy, voicemail), the next attempt goes to the hour of day at which this
// business's own leads answer most often, once the business has at least BEST_TIME_MIN_ANSWERED answered calls.
// Before that, and whenever the setting is off, the retry keeps the morning/afternoon alternation.
//
// Rules (choices where docs/ai-sales-rep/PHASE_4_SMARTER.md left room):
//  - One tenant's calls only (every query carries the tenant id); the last BEST_TIME_LOOKBACK_DAYS days.
//  - Hours are in the zone the lead would be called in: the lead's own, else the one zone of a single-zone country, else
//    the tenant's. (The "By hour" table on the Results tab is a plain report of the lead's zone or the tenant's, and does
//    not look at the country.)
//  - An hour is a candidate only with at least BEST_TIME_MIN_PLACED_PER_HOUR placed calls and only when it overlaps
//    the calling hours, so one lucky call never decides.
//  - Best = highest answer rate; ties go to the hour with more calls, then the earlier hour. When the best hour is the
//    hour the lead just missed, the second best is used (if there is one), so the lead is not called at the same time again.
//  - Counted in the database (one grouped query) and kept for CACHE_MS per tenant.

import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { addWorkingDays, localParts, nextWindowStart, REGION_ZONE, validTimeZone, withLocalTime } from './ai-rep.guard';
import { SINGLE_ZONE_COUNTRIES } from './voice/phone';

export const BEST_TIME_MIN_ANSWERED = 50;
export const BEST_TIME_MIN_PLACED_PER_HOUR = 10;
export const BEST_TIME_LOOKBACK_DAYS = 180;
const CACHE_MS = 10 * 60_000;
const DAY = 86_400_000;

export interface HourStat {
  hour: number;
  placed: number;
  answered: number;
}

export interface HourStats {
  placed: number;
  answered: number;
  hours: HourStat[];
}

export interface BestHour extends HourStat {
  answerRate: number;
}

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const hhmmOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

async function zoneOf(tenantId: string): Promise<string> {
  const row = await prisma.tenantSettings.findUnique({ where: { tenantId }, select: { timezone: true } }).catch(() => null);
  return validTimeZone(row?.timezone) ?? 'UTC';
}

/** Placed and answered calls by hour of day (in the zone the lead is called in) for one tenant, over the last BEST_TIME_LOOKBACK_DAYS days. */
export async function answerStatsByHour(tenantId: string, now: Date = new Date()): Promise<HourStats> {
  const zone = await zoneOf(tenantId);
  const since = new Date(now.getTime() - BEST_TIME_LOOKBACK_DAYS * DAY);
  const countries = JSON.stringify(Object.fromEntries(SINGLE_ZONE_COUNTRIES));
  // callTimeZone() in SQL, so the calls are still counted by one grouped query. "tz" and "country" are the lead's values
  // cleaned the way validRegionZone() and countryInfo() clean them.
  const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    WITH zones AS (SELECT name FROM pg_timezone_names),
    countries AS (SELECT key AS country, value AS zone FROM jsonb_each_text(${countries}::jsonb)),
    calls AS (
      SELECT c.status,
        (c."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(CASE WHEN l.tz ~ ${REGION_ZONE.source} THEN z.name END, k.zone, z.name, ${zone}) AS local_at
      FROM "AiRepCall" c
      -- OFFSET 0 keeps the lookup on the lead's primary key: with out-of-date table statistics the planner would otherwise
      -- read every lead of the business once per call.
      LEFT JOIN LATERAL (
        SELECT btrim(regexp_replace(x.timezone, '[[:space:]]+', ' ', 'g')) AS tz,
          lower(btrim(regexp_replace(x.country, '[[:space:]]+', ' ', 'g'))) AS country
        FROM (SELECT y."tenantId", y.timezone, y.country FROM "Lead" y WHERE y.id = c."leadId" OFFSET 0) x
        WHERE x."tenantId" = ${tenantId}
      ) l ON true
      LEFT JOIN zones z ON lower(z.name) = lower(l.tz)
      LEFT JOIN countries k ON k.country = l.country
      WHERE c."tenantId" = ${tenantId}
        AND c."startedAt" >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND c."startedAt" < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND c.status IN ('COMPLETED', 'NO_ANSWER', 'BUSY', 'VOICEMAIL')
    )
    SELECT extract(hour FROM local_at)::int AS hour, count(*) AS placed, count(*) FILTER (WHERE status = 'COMPLETED') AS answered
    FROM calls GROUP BY 1 ORDER BY 1`);
  const hours = rows.map((r) => ({ hour: Number(r.hour), placed: Number(r.placed ?? 0), answered: Number(r.answered ?? 0) }));
  return { placed: hours.reduce((s, h) => s + h.placed, 0), answered: hours.reduce((s, h) => s + h.answered, 0), hours };
}

const cache = new Map<string, { at: number; stats: HourStats }>();

/** The tenant's stats, counted at most once every CACHE_MS. */
export async function cachedAnswerStats(tenantId: string, now: Date = new Date()): Promise<HourStats> {
  const hit = cache.get(tenantId);
  if (hit && Math.abs(now.getTime() - hit.at) < CACHE_MS) return hit.stats;
  const stats = await answerStatsByHour(tenantId, now);
  cache.set(tenantId, { at: now.getTime(), stats });
  return stats;
}

export function clearBestTimeCache(): void {
  cache.clear();
}

/** Does the hour [h:00, h+1:00) overlap the calling hours? */
function hourInWindow(hour: number, window: { callStart: string; callEnd: string }): boolean {
  const start = minutesOf(window.callStart);
  const end = minutesOf(window.callEnd);
  return hour * 60 < end && hour * 60 + 60 > start;
}

/** The candidate hours, best first (enough calls each; inside the calling hours when given). */
export function rankHours(stats: HourStats, window?: { callStart: string; callEnd: string }): BestHour[] {
  return stats.hours
    .filter((h) => h.placed >= BEST_TIME_MIN_PLACED_PER_HOUR && (!window || hourInWindow(h.hour, window)))
    .map((h) => ({ ...h, answerRate: h.answered / h.placed }))
    .sort((a, b) => b.answerRate - a.answerRate || b.placed - a.placed || a.hour - b.hour);
}

/** The hour for the next attempt, or null when there is not enough data (fewer than 50 answered calls, or no hour with enough calls). */
export function pickBestHour(stats: HourStats, window: { callStart: string; callEnd: string }, missedHour: number | null): BestHour | null {
  if (stats.answered < BEST_TIME_MIN_ANSWERED) return null;
  const ranked = rankHours(stats, window);
  if (!ranked.length) return null;
  if (ranked[0].hour === missedHour && ranked.length > 1) return ranked[1];
  return ranked[0];
}

type WindowSettings = { callStart: string; callEnd: string; callDays: unknown };

/**
 * The next working day after the missed call, at the start of `hour` (not before the calling hours start). When that
 * moment has already passed (the result was handled late), the next calling day on which it is still ahead.
 */
export function retryAtHour(startedAt: Date, hour: number, settings: WindowSettings, timeZone: string, now: Date): Date {
  const days = Array.isArray(settings.callDays) && settings.callDays.every((d) => typeof d === 'number') ? (settings.callDays as number[]) : [1, 2, 3, 4, 5];
  const window = { sendDays: days, quietStart: settings.callStart, quietEnd: settings.callEnd };
  const minutes = Math.max(hour * 60, minutesOf(settings.callStart));
  const day = addWorkingDays(startedAt, 1, window, timeZone);
  const at = withLocalTime(day, hhmmOf(minutes), timeZone);
  return at.getTime() > now.getTime() ? at : nextWindowStart({ ...window, quietStart: hhmmOf(minutes) }, timeZone, now);
}

/**
 * The best hour for a retry after a missed call, when the tenant switched it on and has enough data; else null
 * (the caller keeps the morning/afternoon alternation). Never throws: a failed count falls back to the alternation.
 */
export async function bestRetryHour(tenantId: string, settings: WindowSettings & { bestCallTimeEnabled?: boolean | null }, startedAt: Date, timeZone: string, now: Date): Promise<BestHour | null> {
  if (!settings.bestCallTimeEnabled) return null;
  try {
    const stats = await cachedAnswerStats(tenantId, now);
    return pickBestHour(stats, settings, localParts(startedAt, timeZone).hour);
  } catch {
    return null;
  }
}
