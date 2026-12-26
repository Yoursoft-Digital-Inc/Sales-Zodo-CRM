// After the meeting and after the end. A day after a meeting the AI asks how it went and what the next step should be, and
// takes the answer itself. A week after a win, or three days after a no, it asks once for feedback; that answer is kept on
// the lead for the owner and is never argued with. Leads who opted out are never asked.

import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../common/utils/logger';
import { Enrollment, leadName, NOT_STOPPED_BY_USER, notifyOwner } from './ai-rep.actions';
import { receivedText } from './ai-rep.email-text';
import { logEvent } from './ai-rep.events';
import { check, resolveTimeZone } from './ai-rep.guard';
import { getSettings } from './ai-rep.settings';
import { stopGate } from './ai-rep.stop-gate';
import { sendAsOwner } from './ai-rep.writer';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const MAX_PER_PASS = 20;
const ANSWER_DAYS = 45;
const READ_EVERY_MS = 10 * 60_000;
const lastRead = new Map<string, number>();
/** The next action of a run that only waits for an answer to the message after the meeting. */
export const MEETING_WAIT = 'MEETING_WAIT';

const LEAD = { id: true, firstName: true, lastName: true, companyName: true, email: true, timezone: true, doNotContact: true, status: true, converted: true, convertedAt: true } as const;
type FeedbackLead = Prisma.LeadGetPayload<{ select: typeof LEAD }>;

const hello = (lead: { firstName: string | null }) => `Hi${lead.firstName?.trim() ? ` ${lead.firstName.trim()}` : ''},`;

export const afterMeetingText = (lead: { firstName: string | null }, day: string) =>
  `${hello(lead)}\n\nWe had a meeting planned on ${day}. How was it for you, and is there anything you would still like to know?\n\n` +
  'If it suits you, tell me what you would like as the next step. If we missed each other, just reply with a day and time that works for you.';

/** After the meeting they asked to be contacted later: the message for that day, so the promise is kept. */
export const laterDraft = (enrollment: Enrollment, lead: { firstName: string | null }) =>
  enrollment.nextActionType === MEETING_WAIT
    ? { pendingDraft: { kind: 'ANSWER_LATER', subject: 'Following up as you asked', bodyText: `${hello(lead)}\n\nYou asked me to get back to you around now. Is this a good time to continue, and what would you like as the next step?`, thinking: 'got back to them on the day they asked for' } }
    : {};

export const feedbackText = (lead: { firstName: string | null }, won: boolean) =>
  won
    ? `${hello(lead)}\n\nThank you for choosing us. I have two short questions, so that we can do better:\n\n1. What made you decide to work with us?\n2. What nearly stopped you, or could have been easier?\n\nA line or two is plenty.`
    : `${hello(lead)}\n\nThank you for letting me know. I will not try to change your mind. I have two short questions, only so that we can learn from it:\n\n1. What mattered most in your decision?\n2. What could we have done better?\n\nA line is plenty, and no answer is fine too.`;

/** Meetings that ended about a day ago: the run is opened again with the message ready to go through the usual guard. */
async function afterMeetings(tenantId: string, now: Date): Promise<void> {
  const meetings = await prisma.aiRepMeeting.findMany({
    where: { tenantId, status: 'BOOKED', followUpAt: null, enrollmentId: { not: null }, endsAt: { gte: new Date(now.getTime() - 4 * DAY), lte: new Date(now.getTime() - 18 * HOUR) } },
    orderBy: { endsAt: 'asc' },
    take: MAX_PER_PASS,
  });
  for (const meeting of meetings) {
    const claim = await prisma.aiRepMeeting.updateMany({ where: { id: meeting.id, tenantId, status: 'BOOKED', followUpAt: null }, data: { followUpAt: now } });
    if (!claim.count) continue;
    const lead = meeting.leadId ? await prisma.lead.findFirst({ where: { id: meeting.leadId, tenantId }, select: LEAD }) : null;
    if (!lead?.email?.trim() || lead.doNotContact || lead.converted || ['WON', 'LOST', 'DUPLICATE', 'UNQUALIFIED', 'OUT_OF_SERVICE_AREA'].includes(lead.status)) continue;
    if (await prisma.aiRepMeeting.count({ where: { tenantId, leadId: lead.id, status: 'BOOKED', startsAt: { gt: now } } })) continue; // they meet again soon
    const day = meeting.startsAt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: await resolveTimeZone(tenantId, lead) });
    await prisma.aiRepEnrollment.updateMany({
      // Only a run that ended with this booking: a person's take-over or stop is respected.
      where: { id: meeting.enrollmentId as string, tenantId, status: 'COMPLETED', outcome: 'MEETING_BOOKED' },
      data: {
        status: 'ACTIVE',
        endedAt: null,
        nextActionType: MEETING_WAIT,
        nextActionAt: now,
        offeredSlots: Prisma.DbNull,
        bookingAttempts: 0,
        pendingDraft: { kind: 'ANSWER_LATER', subject: 'How was our meeting?', bodyText: afterMeetingText(lead, day), thinking: 'asked how the meeting went and what the next step should be' },
      },
    });
  }
}

async function askFeedback(tenantId: string, now: Date): Promise<void> {
  const settings = await getSettings(tenantId);
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  // Bounded on both sides, so switching this on never writes to old leads.
  const [won, lost] = await Promise.all([
    prisma.lead.findMany({ where: { tenantId, converted: true, convertedAt: { gte: ago(21), lte: ago(7) }, doNotContact: false, email: { not: null } }, select: LEAD, take: 200 }),
    prisma.aiRepEnrollment.findMany({ where: { tenantId, outcome: 'NOT_INTERESTED', feedbackAskedAt: null, endedAt: { gte: ago(14), lte: ago(3) } }, select: { leadId: true }, take: 200 }),
  ]);
  const lostLeads = await prisma.lead.findMany({ where: { tenantId, id: { in: lost.map((l) => l.leadId) }, doNotContact: false, converted: false, email: { not: null } }, select: LEAD });
  const leads = new Map<string, FeedbackLead>([...lostLeads, ...won].map((l) => [l.id, l]));
  const runs = await prisma.aiRepEnrollment.findMany({
    where: { tenantId, leadId: { in: [...leads.keys()] }, feedbackAskedAt: null, OR: [{ outcome: null }, { outcome: { notIn: ['OPTED_OUT', 'TAKEN_OVER'] } }], AND: [NOT_STOPPED_BY_USER] },
    take: MAX_PER_PASS,
    orderBy: { updatedAt: 'asc' },
  });
  for (const run of runs) {
    const lead = leads.get(run.leadId) as FeedbackLead;
    if (!lead.email?.trim()) continue;
    const claim = await prisma.aiRepEnrollment.updateMany({ where: { id: run.id, tenantId, feedbackAskedAt: null }, data: { feedbackAskedAt: now } });
    if (!claim.count) continue;
    const giveBack = () => prisma.aiRepEnrollment.updateMany({ where: { id: run.id, tenantId, feedbackAskedAt: now }, data: { feedbackAskedAt: null } });
    try {
      const go = await check(
        {
          enabled: settings.enabled, paused: settings.paused, quietStart: settings.quietStart, quietEnd: settings.quietEnd, sendDays: settings.sendDays as number[],
          maxPerLeadPerDay: settings.maxPerLeadPerDay, maxPerTenantPerDay: settings.maxPerTenantPerDay, allowPersonalEmails: settings.allowPersonalEmails,
        },
        run, lead, now,
      );
      const gate = go.ok ? await stopGate({ tenantId, lead, enrollment: run, settings, now }) : go;
      if (!gate.ok) {
        if ('retryAt' in gate) await giveBack(); // not now
        // Never: closed here, so that a later email of theirs is not taken for an answer.
        else await prisma.aiRepEnrollment.updateMany({ where: { id: run.id, tenantId, feedbackAskedAt: now }, data: { feedbackAt: now } });
        continue;
      }
    } catch (error) {
      await giveBack(); // nothing was sent
      throw error;
    }
    // From here on it is never sent twice, whatever happens.
    const sent = await sendAsOwner(run, lead, { subject: lead.converted ? 'Two quick questions' : 'One last question', bodyText: feedbackText(lead, lead.converted) });
    await logEvent(run, 'FEEDBACK_ASKED', `AI Sales Rep asked ${leadName(lead)} for feedback`, { channel: 'EMAIL', emailId: sent.id, metadata: { won: lead.converted } });
  }
}

/** Answers to the feedback questions: kept on the lead, the owner is told, nothing is answered. */
async function readFeedback(tenantId: string, now: Date): Promise<void> {
  // Each lead costs a search through the emails, and nothing here is urgent.
  const last = lastRead.get(tenantId);
  if (last !== undefined && now.getTime() >= last && now.getTime() - last < READ_EVERY_MS) return;
  lastRead.set(tenantId, now.getTime());
  const waiting = await prisma.aiRepEnrollment.findMany({
    where: { tenantId, feedbackAskedAt: { gte: new Date(now.getTime() - ANSWER_DAYS * DAY) }, feedbackAt: null },
    take: 200,
    orderBy: { feedbackAskedAt: 'desc' },
  });
  for (const run of waiting) {
    const lead = await prisma.lead.findFirst({ where: { id: run.leadId, tenantId }, select: LEAD });
    if (!lead?.email?.trim()) continue;
    const { findNewReplies } = await import('./ai-rep.replies');
    const replies = await findNewReplies({ ...run, lastInboundAt: run.feedbackAskedAt } as Enrollment, lead);
    if (!replies.length) continue;
    // The usual reading of a finished run first: an answer that asks to stop blocks further email.
    const { readEmailsAfterEnd } = await import('./ai-rep.engine');
    await readEmailsAfterEnd(tenantId, run.id);
    const read = await prisma.aiRepEvent.findMany({ where: { tenantId, enrollmentId: run.id, emailId: { in: replies.map((r) => r.id) }, type: 'REPLY_RECEIVED' }, select: { emailId: true, metadata: true } });
    const away = new Set(read.filter((e) => (e.metadata as { category?: string } | null)?.category === 'out_of_office').map((e) => e.emailId));
    const reply = replies.filter((r) => !away.has(r.id)).pop();
    if (!reply) {
      // Only an away message: read once, then the wait goes on from there.
      await prisma.aiRepEnrollment.updateMany({ where: { id: run.id, tenantId, feedbackAt: null }, data: { feedbackAskedAt: replies[replies.length - 1].at } });
      continue;
    }
    const claim = await prisma.aiRepEnrollment.updateMany({ where: { id: run.id, tenantId, feedbackAt: null }, data: { feedbackAt: now } });
    if (!claim.count) continue;
    const email = await prisma.email.findFirst({ where: { id: reply.id, tenantId }, select: { bodyText: true, bodyHtml: true } });
    const words = (email ? receivedText(email) : reply.bodyText).trim().slice(0, 2000) || 'The answer could not be read here. Open the email.';
    await logEvent(run, 'FEEDBACK_RECEIVED', `${leadName(lead)} gave feedback: ${words.slice(0, 400)}`, { channel: 'EMAIL', metadata: { won: lead.converted, emailId: reply.id, words } });
    await notifyOwner(run, `Feedback from ${leadName(lead)}`, words.slice(0, 300));
  }
}

export async function sweepFeedback(now: Date): Promise<void> {
  const on = await prisma.aiRepSettings.findMany({ where: { enabled: true, paused: false, feedbackEnabled: true }, select: { tenantId: true } });
  for (const { tenantId } of on) {
    for (const step of [afterMeetings, askFeedback, readFeedback]) {
      try {
        await step(tenantId, now);
      } catch (error) {
        logger.warn('[AI Rep] feedback step failed', { tenantId, step: step.name, error: (error as Error).message });
      }
    }
  }
}
