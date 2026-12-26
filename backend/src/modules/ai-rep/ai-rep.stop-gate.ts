// The last question before the AI contacts a lead: has an email asked to stop that nobody has acted on?
//
// Every received email from the lead's address (and, while thread matching is on, from others in the AI's email threads)
// is read for that once; the verdict is kept in AiRepMailCheck, so a later contact costs no model call. It is asked only
// right before a contact, whatever ended an earlier run and however many emails came after. When an email cannot be read,
// or more are waiting than one pass reads, the contact is held and tried again: not reading is never "no stop".
//
// Booking confirmations, moves and cancellations are the service the lead asked for and do not ask.

import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../common/utils/logger';
import { outreachService } from '../ai-agent/outreach.service';
import { notificationsService } from '../notifications/notifications.service';
import type { Enrollment } from './ai-rep.actions';
import { fillEmptyBodies } from './ai-rep.email-text';
import { logEvent } from './ai-rep.events';
import { withTenantLock } from './ai-rep.lock';
import { stripOurQuotes } from './ai-rep.quotes';
import {
  AI_EMAIL_EVENTS,
  classifyReply,
  excludedAddresses,
  isMailSystemAddress,
  MAX_REPLY_CHARS,
  modelUnavailable,
  NOT_MAIL_SYSTEM,
  notRead,
  sentThreadIds,
  type ReplyClassification,
} from './ai-rep.replies';
import type { AiRepKnowledge } from './ai-rep.types';

const DAY = 86_400_000;
const MINUTE = 60_000;
/** Mail older than this before the AI first worked on the lead is not looked at. */
export const STOP_LOOKBACK_DAYS = 90;
/** Emails of one lead read by the model in one pass; the lead is held until the rest have been read too. */
export const STOP_READS_PER_PASS = 10;
const MAX_CANDIDATES = 500;
/** The most of one email that is read for a stop. A longer one is never taken as clear. */
export const STOP_MAX_CHARS = 20_000;
/** Earlier emails of one business read by the model in one worker tick; the other leads wait their turn. */
export const STOP_READS_PER_TENANT_TICK = 30;
const HOUR = 60 * MINUTE;
const WAITING_TITLE = 'A reply has been waiting over an hour';
const RETRY_MINUTES = [5, 15, 60, 180];
const HELD_TITLE = 'AI Sales Rep is holding contact: an email is not checked yet';
const STOPPED_REASON = 'The lead asked not to be emailed again';

export type StopGate =
  | { ok: true }
  | { ok: false; retryAt: Date; reason: string }
  | { ok: false; block: 'STOP'; reason: string; outcome: 'OPTED_OUT' };

export interface GateInput {
  tenantId: string;
  lead: { id: string; email?: string | null };
  /** Null for a meeting with no run. */
  enrollment: Enrollment | null;
  settings: { enabled: boolean; threadMatchEnabled?: boolean | null; knowledge: unknown };
  now: Date;
}

export interface MailToRead {
  id: string;
  subject: string;
  bodyText: string;
  fromAddress: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export { modelUnavailable, notRead };

/** The verdicts already kept for these emails. */
export const readChecks = (tenantId: string, emailIds: string[]) => prisma.aiRepMailCheck.findMany({ where: { tenantId, emailId: { in: emailIds } } });

/** For an email that could not be read: when it is tried again, and whether a person decided it no longer holds contact. */
export async function readState(tenantId: string, emailId: string): Promise<{ nextTryAt: Date | null; decided: boolean }> {
  const row = await prisma.aiRepMailCheck.findFirst({ where: { tenantId, emailId, verdict: 'UNREADABLE' }, select: { nextTryAt: true, decidedAt: true } });
  return { nextTryAt: row?.nextTryAt ?? null, decided: Boolean(row?.decidedAt) };
}

/** The owner was told that these emails could not be read. */
export async function markTold(tenantId: string, emailIds: string[]): Promise<void> {
  await prisma.aiRepMailCheck.updateMany({ where: { tenantId, emailId: { in: emailIds }, verdict: { in: ['UNREADABLE', 'TOO_LONG'] }, toldAt: null }, data: { toldAt: new Date() } });
}

/**
 * A person resumed the run or added the lead again. For each email the owner was told could not be read, that is their
 * decision to go on without it. It is still read when the model can, and a stop read in it always counts.
 */
export async function decideUnreadable(enrollment: Enrollment, userId: string): Promise<void> {
  const { tenantId, leadId } = enrollment;
  const where = { tenantId, leadId, verdict: { in: ['UNREADABLE', 'TOO_LONG'] }, toldAt: { not: null }, decidedAt: null };
  const rows = await prisma.aiRepMailCheck.findMany({ where, select: { emailId: true } });
  if (!rows.length) return;
  const emailIds = rows.map((r) => r.emailId);
  await prisma.aiRepMailCheck.updateMany({ where: { ...where, emailId: { in: emailIds } }, data: { decidedByUserId: userId, decidedAt: new Date() } });
  await logEvent(enrollment, 'SKIPPED', `A person decided the AI goes on although ${rows.length === 1 ? 'an email' : `${rows.length} emails`} from this lead could not be read`, {
    channel: 'EMAIL',
    metadata: { decidedByUserId: userId, unreadEmailIds: emailIds, stopCheck: true },
  });
}

/** Keeps the verdict of an email the classifier was asked about, wherever it was asked. A stop must be blocked first. */
export async function recordRead(
  tenantId: string,
  leadId: string,
  email: { id: string; fromAddress: string },
  result: ReplyClassification,
  now: Date,
  /** Was the whole email read? */
  complete = true,
  tooLong = false,
): Promise<Date | null> {
  const verdict = result.category === 'unsubscribe' ? 'STOP' : tooLong ? 'TOO_LONG' : notRead(result) ? 'UNREADABLE' : 'CLEAR';
  // Only a part was read: the check reads the rest before the next contact.
  if (verdict === 'CLEAR' && !complete) return null;
  const before = await prisma.aiRepMailCheck.findFirst({ where: { tenantId, emailId: email.id }, select: { attempts: true, verdict: true } });
  // A verdict once reached is not undone by a later failed read.
  if (verdict === 'UNREADABLE' && before && before.verdict !== 'UNREADABLE') return null;
  const attempts = (before?.attempts ?? 0) + 1;
  const wait = verdict === 'TOO_LONG' ? 24 * 60 : RETRY_MINUTES[Math.min(attempts, RETRY_MINUTES.length) - 1];
  const nextTryAt = verdict === 'UNREADABLE' || verdict === 'TOO_LONG' ? new Date(now.getTime() + wait * MINUTE) : null;
  // A meeting guest who is not a lead has no lead to keep it under.
  const data = { leadId: leadId.startsWith('meeting:') ? null : leadId, fromAddress: (email.fromAddress || '').slice(0, 320), verdict, attempts, nextTryAt };
  try {
    await prisma.aiRepMailCheck.upsert({
      where: { tenantId_emailId: { tenantId, emailId: email.id } },
      create: { tenantId, emailId: email.id, ...data },
      update: data,
    });
  } catch (error) {
    // The email or the lead has just been deleted: there is nothing to keep.
    if ((error as { code?: string }).code !== 'P2003') throw error;
  }
  return nextTryAt;
}

/** Blocks further email to the lead, and to the other address that asked. */
export async function blockAfterStop(tenantId: string, leadEmail: string | null | undefined, fromAddress: string): Promise<void> {
  if (leadEmail?.trim()) await outreachService.suppress(tenantId, leadEmail, 'UNSUBSCRIBED', 'ai-rep');
  if (fromAddress?.trim() && !(leadEmail && same(leadEmail, fromAddress))) await outreachService.suppress(tenantId, fromAddress, 'UNSUBSCRIBED', 'ai-rep');
}

/** The emails the AI sent this lead, as they went out: what is taken out of a reply before it is read. */
export async function ownSentTexts(tenantId: string, leadId: string): Promise<string[]> {
  const events = await prisma.aiRepEvent.findMany({
    where: { tenantId, leadId, type: { in: AI_EMAIL_EVENTS }, emailId: { not: null } },
    select: { emailId: true },
    orderBy: { createdAt: 'desc' },
    take: 40,
  });
  if (!events.length) return [];
  const sent = await prisma.email.findMany({ where: { tenantId, id: { in: events.map((e) => e.emailId as string) } }, select: { bodyText: true } });
  return sent.map((m) => m.bodyText || '');
}

/** Reads one email for a request to stop and keeps the verdict. */
export async function readForStop(input: GateInput, email: MailToRead): Promise<{ result: ReplyClassification; retryAt: Date | null }> {
  const { tenantId, lead, now } = input;
  await fillEmptyBodies(tenantId, [email]);
  const own = stripOurQuotes(email.bodyText, await ownSentTexts(tenantId, lead.id));
  let text = `Subject: ${email.subject}\n${own}`;
  const tooLong = text.length > STOP_MAX_CHARS;
  // Beyond the maximum the start and the end are looked at: a stop there still counts, anything else is "not read".
  if (tooLong) text = `${text.slice(0, STOP_MAX_CHARS / 2)}\n[...]\n${text.slice(-STOP_MAX_CHARS / 2)}`;
  const read = await classifyReply(tenantId, { reply: text, sent: [], knowledge: input.settings.knowledge as AiRepKnowledge, maxChars: STOP_MAX_CHARS + 10 });
  if (read.category === 'unsubscribe') await blockAfterStop(tenantId, lead.email, email.fromAddress);
  const result: ReplyClassification = tooLong && read.category !== 'unsubscribe' ? { category: 'other', summary: '', answer: null, confident: false } : read;
  return { result, retryAt: await recordRead(tenantId, lead.id, email, result, now, true, tooLong) };
}

/** The received emails that could hold this lead's request to stop, newest first. */
async function candidates(input: GateInput): Promise<MailToRead[]> {
  const { tenantId, lead, enrollment, settings, now } = input;
  const email = (lead.email || '').trim();
  const first = await prisma.aiRepEvent.findFirst({ where: { tenantId, leadId: lead.id }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
  const since = new Date(Math.min(first?.createdAt.getTime() ?? now.getTime(), now.getTime()) - STOP_LOOKBACK_DAYS * DAY);
  // Deleting an email (moving it to the trash) does not take back what it says.
  const find = async (ids: string[], match: Prisma.EmailWhereInput[] = []) =>
    ids.length
      ? prisma.email.findMany({
          where: { id: { in: ids }, tenantId, status: 'RECEIVED', AND: [{ OR: [{ receivedAt: { gt: since } }, { receivedAt: null, createdAt: { gt: since } }] }, ...match] },
          select: { id: true, subject: true, bodyText: true, fromAddress: true, receivedAt: true, createdAt: true },
          orderBy: [{ receivedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
          take: MAX_CANDIDATES,
        })
      : [];
  // The lead's address now, and every address the AI wrote to them at: correcting an address loses nothing.
  const addresses = new Set([email.toLowerCase()].filter(Boolean));
  const mine = await prisma.aiRepEvent.findMany({ where: { tenantId, leadId: lead.id, type: { in: AI_EMAIL_EVENTS }, emailId: { not: null } }, select: { emailId: true }, orderBy: { createdAt: 'desc' }, take: 40 });
  if (mine.length) {
    const sent = await prisma.email.findMany({ where: { tenantId, id: { in: mine.map((e) => e.emailId as string) } }, select: { toAddresses: true } });
    for (const to of sent.flatMap((m) => (Array.isArray(m.toAddresses) ? (m.toAddresses as unknown[]) : []))) {
      const address = String(typeof to === 'string' ? to : ((to as { email?: unknown })?.email ?? '')).trim().toLowerCase();
      if (address) addresses.add(address);
    }
  }
  // Raw, so the two indexes are used: lower(sender) and the References ids.
  const fromIds = addresses.size
    ? await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "Email" WHERE "tenantId" = ${tenantId} AND lower("fromAddress") IN (${Prisma.join([...addresses])})`)
    : [];
  const own = await find(fromIds.map((r) => r.id));
  let others: typeof own = [];
  // Without thread matching, mail in the thread counts only from a colleague the AI is also working: elsewhere their
  // mail is taken as being about themselves alone.
  if (enrollment) {
    const { ids, senders } = await sentThreadIds(enrollment);
    if (ids.length) {
      const inThread = await prisma.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT "id" FROM "Email" WHERE "tenantId" = ${tenantId} AND ("threadId" IN (${Prisma.join(ids)}) OR "referenceIds" && ARRAY[${Prisma.join(ids)}]::text[])`,
      );
      const rows = (await find(inThread.map((r) => r.id), NOT_MAIL_SYSTEM)).filter(
        (r) => !isMailSystemAddress(r.fromAddress) && !addresses.has(r.fromAddress.trim().toLowerCase()) && !senders.some((s) => same(s, r.fromAddress)),
      );
      // Our own people are left out. A colleague the AI also works counts here: their "stop" in this thread is about it.
      const team = rows.length ? await excludedAddresses(tenantId, rows.map((r) => r.fromAddress), lead.id, false) : new Set<string>();
      others = rows.filter((r) => !team.has(r.fromAddress.trim().toLowerCase()));
      if (settings.threadMatchEnabled !== true && others.length) {
        const working = await excludedAddresses(tenantId, others.map((r) => r.fromAddress), lead.id);
        others = others.filter((r) => working.has(r.fromAddress.trim().toLowerCase()));
      }
    }
  }
  const all = new Map([...own, ...others].map((r) => [r.id, r]));
  return [...all.values()].map((r) => ({ id: r.id, subject: r.subject || '', bodyText: r.bodyText || '', fromAddress: r.fromAddress || '' }));
}

/** A note on the lead's timeline (or activity, without a run), at most once a day. */
async function note(input: GateInput, summary: string): Promise<void> {
  const { tenantId, lead, enrollment } = input;
  const today = { gte: new Date(Date.now() - DAY) };
  if (enrollment) {
    const seen = await prisma.aiRepEvent.findFirst({ where: { tenantId, leadId: lead.id, type: 'SKIPPED', summary, createdAt: today }, select: { id: true } });
    if (!seen) await logEvent(enrollment, 'SKIPPED', summary, { channel: 'EMAIL', metadata: { reason: summary, stopCheck: true } });
    return;
  }
  const row = await prisma.lead.findFirst({ where: { id: lead.id, tenantId }, select: { id: true } });
  if (!row) return;
  const seen = await prisma.leadActivity.findFirst({ where: { leadId: lead.id, title: summary, createdAt: today }, select: { id: true } });
  if (!seen) await prisma.leadActivity.create({ data: { leadId: lead.id, type: 'NOTE', title: summary, metadata: { source: 'ai-rep' } } });
}

/**
 * At most one of these notices for an owner a day, and one for a lead about the same emails, so every held lead is named in
 * its turn. Returns the emails a notice naming this lead covers: only those count as told.
 */
async function tellOwnerHeld(input: GateInput, emailIds: string[]): Promise<string[]> {
  const { tenantId, enrollment } = input;
  if (!enrollment) return [];
  const userId = enrollment.ownerUserId;
  const actionUrl = `/leads/${enrollment.leadId}`;
  return withTenantLock(tenantId, 'stop-notice', async () => {
    // A notice already naming this lead covers the emails that were there when it was made.
    const named = await prisma.notification.findFirst({ where: { tenantId, userId, title: HELD_TITLE, actionUrl }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    const covered = named && emailIds.length
      ? (await prisma.aiRepMailCheck.findMany({ where: { tenantId, emailId: { in: emailIds }, createdAt: { lte: named.createdAt } }, select: { emailId: true } })).map((r) => r.emailId)
      : [];
    if (named && covered.length === emailIds.length) return covered;
    const today = await prisma.notification.findFirst({ where: { tenantId, userId, title: HELD_TITLE, createdAt: { gte: new Date(Date.now() - DAY) } }, select: { id: true } });
    if (today) return covered;
    await notificationsService.create({
      userId,
      tenantId,
      title: HELD_TITLE,
      message:
        'The AI could not read an email to see whether it asks to stop, so it sends nothing to that lead and tries again by itself. ' +
        'The lead\'s timeline shows it. If it stays, read the email yourself (also in the trash). Then pause and resume the lead, or add it again, ' +
        'and the AI goes on without that email. If it asks to stop, mark the lead do not contact.',
      type: 'WARNING',
      actionUrl,
      actionLabel: 'Open lead',
      metadata: { source: 'ai-rep', enrollmentId: enrollment.id },
    });
    return emailIds;
  });
}

/** Records on the lead that a contact is held because an email could not be read, and tells the owner. */
export async function holdUnread(input: GateInput, retryAt: Date, emailIds: string[] = []): Promise<StopGate> {
  const reason = 'Contact is held: an email from this lead could not be checked for a request to stop yet';
  try {
    await note(input, reason);
    const told = await tellOwnerHeld(input, emailIds);
    if (told.length) await markTold(input.tenantId, told);
  } catch (error) {
    logger.warn('[AI Rep] could not record a held contact', { leadId: input.lead.id, error: (error as Error).message });
  }
  return { ok: false, retryAt, reason };
}

/** The reads of each business in the current worker tick (a minute), in this process. */
const tickReads = new Map<string, { tick: number; used: number }>();
export function takeRead(tenantId: string, now: Date): boolean {
  const tick = Math.floor(now.getTime() / MINUTE);
  const entry = tickReads.get(tenantId);
  if (!entry || entry.tick !== tick) {
    tickReads.set(tenantId, { tick, used: 1 });
    return true;
  }
  if (entry.used >= STOP_READS_PER_TENANT_TICK) return false;
  entry.used++;
  return true;
}

/**
 * During an outage a reply is kept unread, so a keen lead would hear nothing: after an hour the owner is told, once per
 * lead until the lead's emails can be read again.
 */
export async function tellReplyWaiting(input: GateInput, receivedAt: Date): Promise<void> {
  const { tenantId, lead, enrollment, now } = input;
  if (!enrollment || now.getTime() - receivedAt.getTime() < HOUR) return;
  const userId = enrollment.ownerUserId;
  const actionUrl = `/leads/${lead.id}`;
  try {
    await withTenantLock(tenantId, 'stop-notice', async () => {
      const first = await prisma.aiRepMailCheck.findFirst({ where: { tenantId, leadId: lead.id, verdict: 'UNREADABLE', decidedAt: null }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
      if (!first) return;
      const seen = await prisma.notification.findFirst({ where: { tenantId, userId, title: WAITING_TITLE, actionUrl, createdAt: { gte: first.createdAt } }, select: { id: true } });
      if (seen) return;
      await notificationsService.create({
        userId,
        tenantId,
        title: WAITING_TITLE,
        message: 'This lead wrote and the AI cannot read it at the moment, so nothing has been answered. Please read the email and answer them if it is urgent.',
        type: 'WARNING',
        actionUrl,
        actionLabel: 'Open lead',
        metadata: { source: 'ai-rep', enrollmentId: enrollment.id },
      });
    });
  } catch (error) {
    logger.warn('[AI Rep] could not tell the owner about a waiting reply', { leadId: lead.id, error: (error as Error).message });
  }
}

type Check = Awaited<ReturnType<typeof readChecks>>[number];
export interface UnreadRead {
  /** The email found to ask to stop (its addresses are blocked already). */
  stop: MailToRead | null;
  /** When the emails that still hold the lead are tried again, and which they are. */
  waiting: Date[];
  holding: string[];
  /** Emails not reached this time: the lead waits for them. */
  left: number;
  results: Map<string, ReplyClassification>;
}

/**
 * The one rule for reading a lead's unread emails (newest first) before anything goes out.
 * - An undecided email that cannot be read holds the lead; it is not tried before its time.
 * - An email a person decided about does not hold, and is tried again before every contact.
 * - One failing email never keeps the others from being read: those tried least often come first, and a failed one waits for
 *   its time. After a failure for want of the model no other undecided one is tried in this pass, nor a decided one while
 *   the lead is held anyway. A decided one is never left out when the lead would otherwise be contacted.
 */
export async function readUnread(input: GateInput, emails: MailToRead[], checks: Check[]): Promise<UnreadRead> {
  const { tenantId, now } = input;
  const known = new Map(checks.map((c) => [c.emailId, c]));
  const out: UnreadRead = { stop: null, waiting: [], holding: [], left: 0, results: new Map() };
  const decided = (email: MailToRead) => Boolean(known.get(email.id)?.decidedAt);
  const attempts = (email: MailToRead) => known.get(email.id)?.attempts ?? 0;
  const order = [...emails].sort((a, b) => Number(decided(a)) - Number(decided(b)) || attempts(a) - attempts(b));
  let reads = 0;
  let down = false;
  for (const email of order) {
    const mayPass = decided(email);
    const due = known.get(email.id)?.nextTryAt;
    const early = Boolean(due && due.getTime() > now.getTime());
    if (!mayPass && early) {
      out.waiting.push(due as Date);
      out.holding.push(email.id);
      continue;
    }
    if (!mayPass && down) { out.left++; continue; }
    if (mayPass && (out.waiting.length || out.left) && (down || early)) continue;
    if (reads >= STOP_READS_PER_PASS || !takeRead(tenantId, now)) { out.left++; continue; }
    reads++;
    const { result, retryAt } = await readForStop(input, email);
    out.results.set(email.id, result);
    if (result.category === 'unsubscribe') return { ...out, stop: email };
    down = down || modelUnavailable(result);
    if (notRead(result) && retryAt && !mayPass) {
      out.waiting.push(retryAt);
      out.holding.push(email.id);
    }
  }
  return out;
}

async function judge(input: GateInput): Promise<StopGate> {
  const { tenantId, lead, enrollment, settings, now } = input;
  const stopped: StopGate = { ok: false, block: 'STOP', reason: STOPPED_REASON, outcome: 'OPTED_OUT' };
  const mail = await candidates(input);
  if (!mail.length) return { ok: true };
  const rows = await prisma.aiRepMailCheck.findMany({ where: { tenantId, emailId: { in: mail.map((m) => m.id) } } });
  const checked = new Map(rows.map((r) => [r.emailId, r]));
  // A stop already found holds while the block is there (a person may lift it).
  for (const row of rows.filter((r) => r.verdict === 'STOP')) {
    for (const address of [lead.email, row.fromAddress]) if (address?.trim() && (await outreachService.isSuppressed(tenantId, address))) return stopped;
  }
  // With the AI Sales Rep switched off nothing is read.
  if (!settings.enabled) return { ok: true };
  let unread = mail.filter((m) => ['UNREADABLE', 'TOO_LONG'].includes(checked.get(m.id)?.verdict ?? 'UNREADABLE'));
  if (!unread.length) return { ok: true };

  // Already classified when it arrived (also before this table existed): that reading counts.
  const handled = await prisma.aiRepEvent.findMany({
    where: { tenantId, type: 'REPLY_RECEIVED', emailId: { in: unread.map((m) => m.id) } },
    select: { emailId: true, metadata: true },
  });
  for (const event of handled) {
    const data = (event.metadata ?? {}) as { category?: string; confident?: boolean };
    const email = unread.find((m) => m.id === event.emailId);
    if (!email || !data.category || (data.category === 'other' && !data.confident)) continue;
    // That reading saw only the start of a long email.
    if (`Subject: ${email.subject}\n${email.bodyText}`.length > MAX_REPLY_CHARS) continue;
    if (data.category === 'unsubscribe') continue; // read again: the block may never have been written
    await recordRead(tenantId, lead.id, email, { category: data.category as ReplyClassification['category'], summary: 'read', answer: null, confident: true }, now);
    unread = unread.filter((m) => m.id !== email.id);
  }

  const { stop, waiting, holding, left } = await readUnread(input, unread, rows);
  if (stop) {
    await prisma.email.updateMany({ where: { tenantId, id: stop.id, leadId: null }, data: { leadId: lead.id } });
    await note(input, `An email from ${stop.fromAddress || 'this lead'} asks to stop: the AI will not contact this lead again`);
    if (enrollment) {
      await notificationsService
        .create({ userId: enrollment.ownerUserId, tenantId, title: 'A lead asked to stop', message: 'An email that had not been acted on asks to stop. Nothing was sent. Please read it.', type: 'INFO', actionUrl: `/leads/${lead.id}`, actionLabel: 'Open lead', metadata: { source: 'ai-rep', enrollmentId: enrollment.id } })
        .catch(() => undefined);
    }
    return stopped;
  }
  if (waiting.length) return holdUnread(input, new Date(Math.min(...waiting.map((d) => d.getTime()))), holding);
  if (left) return { ok: false, retryAt: new Date(now.getTime() + MINUTE), reason: 'Contact waits: earlier emails from this lead are still being checked' };
  return { ok: true };
}

/** May the AI contact this lead now? A check that cannot be made holds the contact. */
export async function stopGate(input: GateInput): Promise<StopGate> {
  try {
    return await judge(input);
  } catch (error) {
    logger.warn('[AI Rep] could not check for a request to stop', { leadId: input.lead.id, error: (error as Error).message });
    return { ok: false, retryAt: new Date(input.now.getTime() + 5 * MINUTE), reason: 'Contact is held: the check for a request to stop could not be made' };
  }
}
