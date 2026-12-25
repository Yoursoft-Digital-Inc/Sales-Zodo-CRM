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
import {
  classifyReply,
  excludedAddresses,
  isMailSystemAddress,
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

const literal = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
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
  await prisma.aiRepMailCheck.updateMany({ where: { tenantId, emailId: { in: emailIds }, verdict: 'UNREADABLE', toldAt: null }, data: { toldAt: new Date() } });
}

/**
 * A person resumed the run or added the lead again. For each email the owner was told could not be read, that is their
 * decision to go on without it. It is still read when the model can, and a stop read in it always counts.
 */
export async function decideUnreadable(enrollment: Enrollment, userId: string): Promise<void> {
  const { tenantId, leadId } = enrollment;
  const where = { tenantId, leadId, verdict: 'UNREADABLE', toldAt: { not: null }, decidedAt: null };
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
export async function recordRead(tenantId: string, leadId: string, email: { id: string; fromAddress: string }, result: ReplyClassification, now: Date): Promise<Date | null> {
  const verdict = result.category === 'unsubscribe' ? 'STOP' : notRead(result) ? 'UNREADABLE' : 'CLEAR';
  const before = await prisma.aiRepMailCheck.findFirst({ where: { tenantId, emailId: email.id }, select: { attempts: true, verdict: true } });
  // A verdict once reached is not undone by a later failed read.
  if (verdict === 'UNREADABLE' && before && before.verdict !== 'UNREADABLE') return null;
  const attempts = (before?.attempts ?? 0) + 1;
  const nextTryAt = verdict === 'UNREADABLE' ? new Date(now.getTime() + RETRY_MINUTES[Math.min(attempts, RETRY_MINUTES.length) - 1] * MINUTE) : null;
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

/** Reads one email for a request to stop and keeps the verdict. */
export async function readForStop(input: GateInput, email: MailToRead): Promise<{ result: ReplyClassification; retryAt: Date | null }> {
  const { tenantId, lead, now } = input;
  await fillEmptyBodies(tenantId, [email]);
  const result = await classifyReply(tenantId, { reply: `Subject: ${email.subject}\n${email.bodyText}`, sent: [], knowledge: input.settings.knowledge as AiRepKnowledge });
  if (result.category === 'unsubscribe') await blockAfterStop(tenantId, lead.email, email.fromAddress);
  return { result, retryAt: await recordRead(tenantId, lead.id, email, result, now) };
}

/** The received emails that could hold this lead's request to stop, newest first. */
async function candidates(input: GateInput): Promise<MailToRead[]> {
  const { tenantId, lead, enrollment, settings, now } = input;
  const email = (lead.email || '').trim();
  const first = await prisma.aiRepEvent.findFirst({ where: { tenantId, leadId: lead.id }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
  const since = new Date(Math.min(first?.createdAt.getTime() ?? now.getTime(), now.getTime()) - STOP_LOOKBACK_DAYS * DAY);
  const find = (match: Prisma.EmailWhereInput[]) =>
    prisma.email.findMany({
      where: { tenantId, status: 'RECEIVED', deletedAt: null, AND: [{ OR: [{ receivedAt: { gt: since } }, { receivedAt: null, createdAt: { gt: since } }] }, ...match] },
      select: { id: true, subject: true, bodyText: true, fromAddress: true, receivedAt: true, createdAt: true },
      orderBy: [{ receivedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: MAX_CANDIDATES,
    });
  const own = email ? await find([{ fromAddress: { equals: literal(email), mode: 'insensitive' } }]) : [];
  let others: typeof own = [];
  if (settings.threadMatchEnabled === true && enrollment) {
    const { ids, senders } = await sentThreadIds(enrollment);
    if (ids.length) {
      const rows = (await find([{ OR: [{ threadId: { in: ids } }, { referenceIds: { hasSome: ids } }] }, ...NOT_MAIL_SYSTEM])).filter(
        (r) => !isMailSystemAddress(r.fromAddress) && !(email && same(r.fromAddress, email)) && !senders.some((s) => same(s, r.fromAddress)),
      );
      const team = rows.length ? await excludedAddresses(tenantId, rows.map((r) => r.fromAddress), lead.id) : new Set<string>();
      others = rows.filter((r) => !team.has(r.fromAddress.trim().toLowerCase()));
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

/** One notice a day to the owner, however many leads are held (a model outage holds them all). */
async function tellOwnerHeld(input: GateInput): Promise<void> {
  const { tenantId, enrollment } = input;
  if (!enrollment) return;
  const userId = enrollment.ownerUserId;
  await withTenantLock(tenantId, 'stop-notice', async () => {
    const seen = await prisma.notification.findFirst({ where: { tenantId, userId, title: HELD_TITLE, createdAt: { gte: new Date(Date.now() - DAY) } }, select: { id: true } });
    if (seen) return;
    await notificationsService.create({
      userId,
      tenantId,
      title: HELD_TITLE,
      message:
        'The AI could not read an email to see whether it asks to stop, so it sends nothing to that lead and tries again by itself. ' +
        'The lead\'s timeline shows it. If it stays, read the email yourself. Then pause and resume the lead, or add it again, ' +
        'and the AI goes on without that email. If it asks to stop, mark the lead do not contact.',
      type: 'WARNING',
      actionUrl: `/leads/${enrollment.leadId}`,
      actionLabel: 'Open lead',
      metadata: { source: 'ai-rep', enrollmentId: enrollment.id },
    });
  });
}

/** Records on the lead that a contact is held because an email could not be read, and tells the owner. */
export async function holdUnread(input: GateInput, retryAt: Date, emailIds: string[] = []): Promise<StopGate> {
  const reason = 'Contact is held: an email from this lead could not be checked for a request to stop yet';
  try {
    await note(input, reason);
    await tellOwnerHeld(input);
    if (input.enrollment) await markTold(input.tenantId, emailIds);
  } catch (error) {
    logger.warn('[AI Rep] could not record a held contact', { leadId: input.lead.id, error: (error as Error).message });
  }
  return { ok: false, retryAt, reason };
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
  let unread = mail.filter((m) => (checked.get(m.id)?.verdict ?? 'UNREADABLE') === 'UNREADABLE');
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
    if (data.category === 'unsubscribe') continue; // read again: the block may never have been written
    await recordRead(tenantId, lead.id, email, { category: data.category as ReplyClassification['category'], summary: 'read', answer: null, confident: true }, now);
    unread = unread.filter((m) => m.id !== email.id);
  }

  const waiting: Date[] = [];
  const holding: string[] = [];
  let reads = 0;
  let left = 0;
  let down = false;
  for (const email of unread) {
    const due = checked.get(email.id)?.nextTryAt;
    // A person decided this one no longer holds contact. It is still read when its time comes, for a stop.
    const decided = Boolean(checked.get(email.id)?.decidedAt);
    if (due && due.getTime() > now.getTime()) {
      if (!decided) { waiting.push(due); holding.push(email.id); }
      continue;
    }
    // While the model is down one try per pass is enough.
    if (down || reads >= STOP_READS_PER_PASS) { if (!decided) left++; continue; }
    reads++;
    const { result, retryAt } = await readForStop(input, email);
    if (result.category === 'unsubscribe') {
      await prisma.email.updateMany({ where: { tenantId, id: email.id, leadId: null }, data: { leadId: lead.id } });
      await note(input, `An email from ${email.fromAddress || 'this lead'} asks to stop: the AI will not contact this lead again`);
      if (enrollment) {
        await notificationsService
          .create({ userId: enrollment.ownerUserId, tenantId, title: 'A lead asked to stop', message: 'An email that had not been acted on asks to stop. Nothing was sent. Please read it.', type: 'INFO', actionUrl: `/leads/${lead.id}`, actionLabel: 'Open lead', metadata: { source: 'ai-rep', enrollmentId: enrollment.id } })
          .catch(() => undefined);
      }
      return stopped;
    }
    if (notRead(result)) {
      if (retryAt && !decided) { waiting.push(retryAt); holding.push(email.id); }
      down = modelUnavailable(result);
    }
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
