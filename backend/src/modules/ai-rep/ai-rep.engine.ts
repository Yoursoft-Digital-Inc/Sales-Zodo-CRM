// The engine: decides and does the next thing for one AI Sales Rep enrollment.
// It follows the decision list in docs/ai-sales-rep/PHASE_1_FOUNDATION_EMAIL.md
// (load, stop checks, replies, status gate, due, finished, guard, product,
// write, approve or send). Every send goes through the guard first.

import { agentConfig } from '../ai-agent/agent-config';
import { readUsage } from '../ai-agent/agent-limits';
import { bookingActive, bookingStep, readOffered, stripQuoted } from './booking/booking.engine';
import { fillEmptyBodies } from './ai-rep.email-text';
import { stripOurQuotes } from './ai-rep.quotes';
import { blockAfterStop, holdUnread, markTold, modelUnavailable, notRead, readChecks, readForStop, readState, recordRead, readUnread, ownSentTexts, stopGate, tellReplyWaiting, type GateInput } from './ai-rep.stop-gate';
import { gapCandidate, recordGap } from './ai-rep.gaps';
import { CallFacts, decideReply, safeMessage } from './ai-rep.reply-brain';
import { decideStep } from './ai-rep.step-brain';
import { countedSince, fixedAnswer, FULL_MAX_ANSWERS, fullAutopilot, PERSON_REASON, tellMeeting, tellTeam } from './ai-rep.autopilot';
import { chooseMessageChannel } from './ai-rep.message-channel';
import { messageGuardSettings } from './ai-rep.message-engine';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../common/utils/logger';
import { isPersonalEmail, outreachService } from '../ai-agent/outreach.service';
import { logEvent } from './ai-rep.events';
import { assertLease, attachLease, LeaseLostError } from './ai-rep.lease';
import { createOwnerTask, Enrollment, handOver, leadName, notifyOwner, save, stopEnrollment } from './ai-rep.actions';
import { handleOpenCall, runCallStep } from './ai-rep.call-engine';
import { addWorkingDays, callTimeZone, check, GuardResult, GuardSettings, resolveTimeZone } from './ai-rep.guard';
import { classifyReply, findNewReplies, MAX_REPLY_CHARS, FoundReply, ReplyClassification, SentContext, knowledgeText } from './ai-rep.replies';
import { nextReplyBatch } from './ai-rep.reply-batch';
import { isReengagedRun, reengageAllowedAfterRun, reengageBlockedNow, writeReengageEmail } from './ai-rep.reengage';
import { emailCount, nextPlanAction, planPosition, resolvePlan } from './ai-rep.plan';
import { getSettings } from './ai-rep.settings';
import { introEventMetadata, introForFirstEmail } from './ai-rep.intro-test';
import { leadCallNumber } from './voice/phone';
import { callNote, localLabel, missingForCall, prepareCall, requestedCall, SOON_MS } from './ai-rep.call-request';
import { fillLeadDetails, keepDetails, learnFromReply } from './ai-rep.lead-details';
import { leadAgreed, storedClosing, makeClient } from './ai-rep.convert';
import { ensureResearch } from './ai-rep.research';
import { AFTER_CALL } from './ai-rep.call-results';
import { laterDraft, MEETING_WAIT } from './ai-rep.feedback';
import { handleInboundMessages, messagesCanReach, lastCallUnanswered, messagingOn, runMessageStep } from './ai-rep.message-engine';
import { AiRepKnowledge, AiRepOutcome, AiRepPlanChannel, AiRepPlanStep, CLOSED_LEAD_STATUSES } from './ai-rep.types';
import { stripClosing } from '../sales-ai/write-email.service';
import { chooseProduct, sendAsOwner, writeStepEmail } from './ai-rep.writer';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RETRY_AFTER_ERROR_MINUTES = 15;
const MAX_FAILURES = 3;
const MAX_AUTO_ANSWERS = 2;
/** Answers in one conversation when the AI thinks each one through; after that a person takes over. */
const MAX_THOUGHT_ANSWERS = 8;
const AUTO_REPLY_PAUSE_WORKING_DAYS = 2;
const OUT_OF_OFFICE_WORKING_DAYS = 3;
const FALLBACK_LAST_GAP_DAYS = 3;
const MAX_CONTEXT_REPLY_CHARS = 3000;
const MAX_ERROR_CHARS = 300;

export type EngineOutcome =
  | 'missing'
  | 'finished'
  | 'disabled'
  | 'stopped'
  | 'reply'
  | 'waiting'
  | 'not_due'
  | 'completed'
  | 'retry_later'
  | 'blocked'
  | 'draft_ready'
  | 'sent'
  | 'skipped'
  | 'call_started'
  | 'error';

export interface EngineResult {
  outcome: EngineOutcome;
  detail?: string;
}

type Settings = Awaited<ReturnType<typeof getSettings>>;

interface EngineLead {
  id: string;
  tenantId: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  companyName: string | null;
  industry: string | null;
  website: string | null;
  productInterest: string | null;
  serviceType: string | null;
  notes: string | null;
  status: string;
  timezone: string | null;
  doNotContact: boolean;
  phone: string | null;
  mobileNo: string | null;
  country: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  propertyAddress: string | null;
  smsConsent: boolean;
  whatsappConsent: boolean;
  callConsent: boolean;
  /** What is known about them, for the prompts (ai-rep.research). Not a column. */
  research?: string;
}

const LEAD_SELECT = {
  id: true,
  tenantId: true,
  firstName: true,
  lastName: true,
  email: true,
  companyName: true,
  industry: true,
  website: true,
  productInterest: true,
  serviceType: true,
  notes: true,
  status: true,
  timezone: true,
  doNotContact: true,
  phone: true,
  mobileNo: true,
  country: true,
  city: true,
  state: true,
  zipCode: true,
  propertyAddress: true,
  smsConsent: true,
  whatsappConsent: true,
  callConsent: true,
  jobTitle: true,
  companySize: true,
  numberOfUsers: true,
  useCase: true,
  currentSolution: true,
  budgetRange: true,
  purchaseTimeline: true,
  isDecisionMaker: true,
} as const;

const numberArray = (value: unknown, fallback: number[]): number[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'number') ? (value as number[]) : fallback;

export function guardSettings(settings: Settings): GuardSettings {
  return {
    enabled: settings.enabled,
    paused: settings.paused,
    quietStart: settings.quietStart,
    quietEnd: settings.quietEnd,
    sendDays: numberArray(settings.sendDays, [1, 2, 3, 4, 5]),
    maxPerLeadPerDay: settings.maxPerLeadPerDay,
    maxPerTenantPerDay: settings.maxPerTenantPerDay,
    allowPersonalEmails: settings.allowPersonalEmails,
    addressMissing: settings.requireSenderAddress === true && !settings.senderAddress?.trim(),
  };
}

const gateInput = (enrollment: Enrollment, lead: EngineLead, settings: Settings, now: Date): GateInput => ({ tenantId: enrollment.tenantId, lead, enrollment, settings, now });

/** Right before a contact: the guard, then whether an unhandled email asks to stop. */
async function allowed(settings: Settings, cfg: GuardSettings, enrollment: Enrollment, lead: EngineLead, now: Date): Promise<GuardResult> {
  const verdict = await check(cfg, enrollment, lead, now);
  if (!verdict.ok) return verdict;
  const gate = await stopGate(gateInput(enrollment, lead, settings, now));
  return gate.ok ? verdict : gate;
}

/** An email that could not be read: nothing is done with it or planned until it can be. */
async function waitForReading(enrollment: Enrollment, retryAt: Date): Promise<EngineResult> {
  const later = enrollment.status === 'ACTIVE' && (!enrollment.nextActionAt || enrollment.nextActionAt.getTime() < retryAt.getTime());
  await save(enrollment, later ? { nextActionAt: retryAt } : {});
  return { outcome: 'retry_later', detail: retryAt.toISOString() };
}

/** Emails already sent by the AI to this lead, oldest first, for the classifier's context. */
async function sentContext(enrollment: Enrollment): Promise<SentContext[]> {
  const events = await prisma.aiRepEvent.findMany({
    // Only this run: a re-enrolled lead keeps the same row, and its earlier run's emails are not context.
    where: {
      tenantId: enrollment.tenantId,
      enrollmentId: enrollment.id,
      type: { in: ['EMAIL_SENT', 'AUTO_REPLIED'] },
      emailId: { not: null },
      createdAt: { gte: enrollment.startedAt },
    },
    select: { emailId: true },
    orderBy: { createdAt: 'asc' },
    take: 10,
  });
  const ids = events.map((e) => e.emailId).filter((id): id is string => Boolean(id));
  if (!ids.length) return [];
  const emails = await prisma.email.findMany({
    where: { tenantId: enrollment.tenantId, id: { in: ids } },
    select: { id: true, subject: true, bodyText: true },
  });
  const byId = new Map(emails.map((e) => [e.id, e]));
  return ids
    .map((id) => byId.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e))
    .map((e) => ({ subject: e.subject || '', bodyText: e.bodyText || '' }));
}

/** Counted for this run only (since startedAt): a re-enrol resets the row but keeps its old events. */
const countAutoAnswers = (enrollment: Enrollment, since = enrollment.startedAt) =>
  prisma.aiRepEvent.count({
    where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, type: 'AUTO_REPLIED', createdAt: { gte: since } },
  });

const replySubject = (subject: string) => (/^\s*re:/i.test(subject) ? subject.trim() : `Re: ${subject.trim() || 'your message'}`);

/** Calls can be used for this lead once a number is known: calls are on, there is an agent, attempts are left and the plan still has a step for it. */
export function callsOpen(enrollment: Enrollment, settings: Settings): boolean {
  const plan = resolvePlan(settings);
  return (
    settings.callsEnabled &&
    Boolean(settings.voiceAgentId) &&
    plan.custom &&
    planPosition(enrollment, true) < plan.steps.length &&
    !enrollment.phoneBad &&
    (enrollment.callAttempts ?? 0) < settings.maxCallAttempts
  );
}

/** A call can be the next thing: calls are open for this lead and there is a number. */
export function callPossible(enrollment: Enrollment, lead: { phone: string | null; mobileNo: string | null; country: string | null }, settings: Settings): boolean {
  return callsOpen(enrollment, settings) && Boolean(leadCallNumber(lead));
}

/** What the AI is told about phoning this lead. */
export function callFactsFor(lead: Pick<EngineLead, 'phone' | 'mobileNo' | 'country' | 'timezone'>, planned: { at: Date } | null, now: Date): CallFacts {
  const zone = callTimeZone(lead);
  return {
    numberEnding: leadCallNumber(lead)?.number.slice(-4) ?? null,
    missing: missingForCall(lead),
    localNow: zone ? `${localLabel(now, zone)} ${now.getUTCFullYear()}` : null,
    planned: planned && zone ? localLabel(planned.at, zone) : null,
  };
}

/** The channels that are switched on and possible for this lead now. */
async function possibleChannels(enrollment: Enrollment, lead: EngineLead, settings: Settings, customPlan: boolean, now: Date): Promise<AiRepPlanChannel[]> {
  const out = new Set<AiRepPlanChannel>();
  if (lead.email?.trim()) out.add('EMAIL');
  if (customPlan) {
    if (callPossible(enrollment, lead, settings)) out.add('CALL');
    const cfg = messageGuardSettings(settings);
    if (cfg.whatsappEnabled && (await chooseMessageChannel({ ...cfg, smsEnabled: false }, enrollment.tenantId, lead, 'FOLLOW_UP', now)).channel) out.add('WHATSAPP');
    if (cfg.smsEnabled && (await chooseMessageChannel({ ...cfg, whatsappEnabled: false }, enrollment.tenantId, lead, 'FOLLOW_UP', now)).channel) out.add('SMS');
  }
  return [...out];
}

/** Sends an answer the AI decided on, and moves the next planned step at least two working days out. The guard has said "go". */
interface Answer {
  subject: string;
  bodyText: string;
  thinking: string;
  /** A ready-made text (ai-rep.autopilot fixedAnswer). */
  fixed?: boolean;
  gapId?: string;
}

async function sendAnswer(
  enrollment: Enrollment,
  lead: EngineLead,
  answer: Answer,
  guardCfg: GuardSettings,
  timeZone: string,
  now: Date,
  patch: Prisma.AiRepEnrollmentUpdateManyMutationInput = {},
  /** A call promised to the lead keeps its time. */
  keepCallAt: Date | null = null,
): Promise<void> {
  await assertLease(enrollment);
  const sent = await sendAsOwner(enrollment, lead, { subject: answer.subject, bodyText: answer.bodyText });
  const earliest = addWorkingDays(now, AUTO_REPLY_PAUSE_WORKING_DAYS, guardCfg, timeZone);
  const next = enrollment.nextActionAt && enrollment.nextActionAt.getTime() > earliest.getTime() ? enrollment.nextActionAt : earliest;
  await save(enrollment, { ...patch, lastActionAt: now, nextActionAt: keepCallAt ?? next, pendingDraft: Prisma.DbNull });
  await logEvent(enrollment, 'AUTO_REPLIED', `AI Sales Rep answered ${leadName(lead)}${answer.thinking ? `: ${answer.thinking}` : ''}`, {
    channel: 'EMAIL',
    emailId: sent.id,
    metadata: { thinking: answer.thinking, ...(answer.fixed ? { fixed: true } : {}), ...(answer.gapId ? { gapId: answer.gapId } : {}) },
  });
}

/** The lead wants a call: it is placed at `at` (through the call guard), whatever the plan had next. */
export async function planCall(
  enrollment: Enrollment,
  lead: Parameters<typeof leadName>[0],
  settings: Settings,
  thinking: string,
  at: Date,
  when: string,
  patch: Prisma.AiRepEnrollmentUpdateManyMutationInput,
): Promise<void> {
  const position = planPosition(enrollment, resolvePlan(settings).custom);
  await save(enrollment, { ...patch, nextActionAt: at, nextActionType: 'CALL' });
  await logEvent(enrollment, 'DECIDED', `AI Sales Rep will call ${leadName(lead)}${when ? ` on ${when}, their local time` : ' now'}: ${thinking}`, {
    channel: 'CALL',
    metadata: { move: 'CALL', position, thinking, requested: true, callAt: at.toISOString() },
  });
}

/** An answer that was ready outside the sending hours and waits on the enrollment for its time. */
function waitingAnswer(enrollment: Enrollment): (Answer & { callAt: Date | null }) | null {
  const draft = enrollment.pendingDraft as { kind?: string; subject?: string; bodyText?: string; thinking?: string; callAt?: string; fixed?: boolean; gapId?: string } | null;
  if (draft?.kind !== 'ANSWER_LATER' || !draft.bodyText) return null;
  return { subject: draft.subject || 'Re: your message', bodyText: draft.bodyText, thinking: draft.thinking || '', callAt: draft.callAt ? new Date(draft.callAt) : null, fixed: draft.fixed, gapId: draft.gapId };
}

/**
 * The AI thinks about the reply and does the next thing itself. Null = not decided here: the plain rules below apply.
 * Opt-outs, refusals and away messages never come here to be argued with; their rules are fixed.
 */
async function thinkAndAct(ctx: {
  enrollment: Enrollment;
  lead: EngineLead;
  settings: Settings;
  replies: FoundReply[];
  category: ReplyClassification['category'];
  summary: string;
  guardCfg: GuardSettings;
  timeZone: string;
  now: Date;
  planned: { at: Date } | null;
  offerMeeting: () => Promise<EngineResult | null>;
  /** Every email handled in this run, so none of them is repeated as history. */
  batchIds: string[];
  /** The lead's own words, when `replies` is a phone call: no written yes, and no second call from it. */
  phone?: string;
}): Promise<EngineResult | null> {
  const { enrollment, lead, settings, replies, category, summary, guardCfg, timeZone, now } = ctx;
  if (enrollment.status !== 'ACTIVE') return null;
  const newest = replies[replies.length - 1];
  const lastInboundAt = newest.at;
  const knowledge = settings.knowledge as AiRepKnowledge;
  const { planned } = ctx;
  const full = fullAutopilot(settings);
  const said = replies.map((r) => ({ ...r, bodyText: stripQuoted(r.bodyText) || r.bodyText }));
  const decision = await decideReply({
    enrollment,
    lead,
    knowledge,
    reply: replyText(said),
    replyIds: ctx.batchIds,
    category,
    channel: 'EMAIL',
    canCall: ctx.phone === undefined && callsOpen(enrollment, settings),
    calls: callFactsFor(lead, planned, now),
    ...(ctx.phone === undefined && canClose(settings) ? { canClose: true } : {}),
    ...(ctx.phone === undefined ? {} : { spoken: true }),
    ...(settings.researchEnabled === true || storedClosing(enrollment.closing) ? { learn: true } : {}),
    meetingsAutomatic: settings.bookingEnabled && Boolean(await bookingActive(enrollment.tenantId, enrollment.ownerUserId)),
    now,
    ...(settings.knowledgeGapsEnabled === true || full ? { gaps: true } : {}),
    ...(full ? { full } : {}),
  });
  if (!decision) return null;
  const { move } = decision;
  // D4: once the thinking step ran, its value counts, not the first classifier's.
  const missing = category === 'wrong_person' ? null : gapCandidate(decision.unansweredQuestion, { knowledge, lead, reply: said.map((r) => r.bodyText).join('\n') });
  let { message } = decision;
  const thinking = decision.thinking || summary;
  await assertLease(enrollment);
  const learned = await learnFromReply(enrollment, lead, { phone: decision.leadPhone, timeZone: decision.leadTimeZone }, said.map((r) => r.bodyText).join('\n'));

  // Only their own words count as proof: never our earlier email quoted below them, nor the notes around a phone call.
  const words = ctx.phone ?? replies.map((r) => stripQuoted(r.bodyText)).join('\n');
  if (decision.details) await keepDetails(enrollment, lead, decision.details, words, ctx.phone !== undefined ? 'the phone call' : 'their reply');

  const hot = category === 'interested' || category === 'meeting_request' || move === 'offer_meeting' || move === 'call' || move === 'close';
  if (decision.personNeeded) return toPerson(`${PERSON_REASON[decision.personNeeded]}: ${thinking}`, undefined, null, decision.personNeeded);
  // A refusal is never answered back: the AI may only agree to write later, or stop.
  if (move === 'stop' && full && category !== 'not_interested') {
    await stopNotInterested(enrollment, lead, thinking, lastInboundAt, now);
    await notifyOwner(enrollment, `${leadName(lead)} is not interested`, `The AI stopped: ${thinking}`);
    return { outcome: 'reply', detail: 'not_interested' };
  }
  if (move === 'stop') return category === 'not_interested' ? null : toPerson(`replied, and the AI thinks they do not want this: ${thinking}`);
  if (move === 'follow_up_later') {
    const next = new Date(now.getTime() + decision.followUpDays * DAY);
    await save(enrollment, { lastInboundAt, nextActionAt: next, ...laterDraft(enrollment, lead) });
    await logEvent(enrollment, 'RESCHEDULED', `AI Sales Rep will write to ${leadName(lead)} again on ${next.toISOString().slice(0, 10)}: ${thinking}`, {
      channel: 'EMAIL',
      metadata: { nextActionAt: next.toISOString(), thinking, cancelsCall: true },
    });
    return { outcome: 'reply', detail: 'follow_up_later' };
  }
  if (category === 'not_interested') return null;

  if (hot) await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { temperature: 'HOT' } });
  if (move === 'hand_over') return toPerson(thinking, undefined, missing);
  if (move === 'close') {
    const agreed = await leadAgreed({ enrollment, settings, words: decision.agreedWords ?? '', said: words, now });
    if (agreed.kind === 'person') return toPerson(agreed.reason);
    if (agreed.kind === 'ready') {
      // The thank-you goes first, when an email may go out now; the owner is told either way.
      if (message && (await allowed(settings, guardCfg, enrollment, lead, now)).ok) {
        await assertLease(enrollment);
        const sent = await sendAsOwner(enrollment, lead, { subject: replySubject(newest.subject), bodyText: message });
        await logEvent(enrollment, 'AUTO_REPLIED', `AI Sales Rep thanked ${leadName(lead)} for the order`, { channel: 'EMAIL', emailId: sent.id, metadata: { thinking } });
      }
      await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: { lastInboundAt } });
      const made = await makeClient(enrollment, agreed.closing, now);
      return { outcome: 'reply', detail: made ? 'converted' : 'handover' };
    }
    message = agreed.question;
  }
  if (move === 'call') {
    const request = await prepareCall({ enrollment, lead, settings, otherNumber: learned.otherNumber, callAt: decision.callAt, now });
    if (request.kind === 'person') return toPerson(`${request.reason}: ${thinking}`);
    if (request.kind === 'call') {
      const later = request.at.getTime() - now.getTime() > SOON_MS;
      let confirmed: Prisma.AiRepEnrollmentUpdateManyMutationInput = {};
      // A call that is not right now is confirmed by email, when an email may go out now.
      if (later && settings.mode !== 'APPROVE_FIRST' && (await allowed(settings, guardCfg, enrollment, lead, now)).ok) {
        await assertLease(enrollment);
        const sent = await sendAsOwner(enrollment, lead, { subject: replySubject(newest.subject), bodyText: callNote(lead.firstName, request) });
        await logEvent(enrollment, 'AUTO_REPLIED', `AI Sales Rep told ${leadName(lead)} when it will call`, { channel: 'EMAIL', emailId: sent.id, metadata: { callAt: request.at.toISOString() } });
        confirmed = { lastActionAt: now };
      }
      const when = later ? localLabel(request.at, request.timeZone) : '';
      await planCall(enrollment, lead, settings, thinking, request.at, when, { lastInboundAt, pendingDraft: Prisma.DbNull, ...confirmed });
      await notifyOwner(enrollment, `${leadName(lead)} asked for a call`, later ? `The AI will call on ${when} (their local time).` : 'The AI is about to call.');
      return { outcome: 'reply', detail: 'call_next' };
    }
    message = full && learned.otherNumber ? request.question : message ?? request.question; // a number or a place is missing: ask for it
  }
  // A planned call stays planned whatever is answered now, unless they called it off.
  let keepCallAt = planned?.at ?? null;
  if (keepCallAt && decision.cancelCall) {
    keepCallAt = null;
    await logEvent(enrollment, 'RESCHEDULED', `${leadName(lead)} no longer wants the planned call: ${thinking}`, { channel: 'CALL', metadata: { cancelsCall: true } });
  }
  if (move === 'offer_meeting') {
    const offered = await ctx.offerMeeting();
    if (offered) return offered;
  }
  // Full autopilot: a ready-made answer keeps the conversation going while the owner is told what is missing.
  const fixed = !message && full ? await fixedAnswer(enrollment, lead, move === 'offer_meeting' ? 'meeting' : 'question') : null;
  message = message ?? fixed;
  if (!message) return toPerson(`the AI had no answer it could be sure of: ${thinking}`, undefined, missing);
  const gapId = full && missing && settings.knowledgeGapsEnabled === true ? await recordGap(enrollment.tenantId, missing) : null;
  if (full && move === 'offer_meeting') await tellMeeting(enrollment, lead, words);
  else if (full && (missing || fixed || decision.forTeam)) await tellTeam(enrollment, lead, missing, thinking);

  const answer: Answer = { subject: replySubject(newest.subject), bodyText: message, thinking, ...(fixed ? { fixed: true } : {}), ...(gapId ? { gapId } : {}) };
  const draft = { subject: answer.subject, bodyText: message, kind: 'REPLY' } as Prisma.InputJsonValue;
  if (settings.mode === 'APPROVE_FIRST') return toPerson(`the AI wrote an answer for you to approve: ${thinking}`, draft);
  const most = full ? FULL_MAX_ANSWERS : MAX_THOUGHT_ANSWERS;
  if ((await countAutoAnswers(enrollment, full ? await countedSince(enrollment) : undefined)) >= most) return toPerson(`the AI already answered ${most} times: ${thinking}`, draft);

  const guard = await allowed(settings, guardCfg, enrollment, lead, now);
  if (guard.ok) {
    await sendAnswer(enrollment, lead, answer, guardCfg, timeZone, now, { lastInboundAt, ...(planned && !keepCallAt ? { nextActionType: 'EMAIL' } : {}) }, keepCallAt);
    if (hot) await notifyOwner(enrollment, `${leadName(lead)} is interested`, `The AI answered: ${thinking}`);
    return { outcome: 'reply', detail: 'auto_replied' };
  }
  if ('block' in guard) {
    if (guard.block !== 'STOP') return toPerson(`the answer could not be sent (${guard.reason}): ${thinking}`, draft);
    await save(enrollment, { lastInboundAt });
    await stopEnrollment(enrollment, guard.reason, (guard.outcome as AiRepOutcome) ?? null, now);
    return { outcome: 'reply', detail: 'blocked' };
  }
  // Outside the sending hours or over a limit: the answer is kept and goes out at the next allowed time.
  await save(enrollment, { lastInboundAt, nextActionAt: guard.retryAt, pendingDraft: { ...answer, kind: 'ANSWER_LATER', ...(keepCallAt ? { callAt: keepCallAt.toISOString() } : {}) } });
  await logEvent(enrollment, 'RESCHEDULED', `AI Sales Rep wrote an answer to ${leadName(lead)} and will send it in the next sending hours: ${thinking}`, {
    channel: 'EMAIL',
    metadata: { nextActionAt: guard.retryAt.toISOString(), thinking },
  });
  return { outcome: 'reply', detail: 'answer_scheduled' };

  async function toPerson(reason: string, kept?: Prisma.InputJsonValue, gapQuestion?: string | null, personNeeded?: string): Promise<EngineResult> {
    await handOver(enrollment, lead, reason, { lastInboundAt, gapQuestion: full && settings.knowledgeGapsEnabled !== true ? null : gapQuestion, personNeeded, ...(ctx.phone === undefined ? {} : { callStep: false }), ...(kept ? { draft: kept } : {}), ...(hot && !personNeeded ? { outcome: 'INTERESTED' as const } : {}) });
    if (hot && !personNeeded) await createOwnerTask(enrollment, lead, summary);
    return { outcome: 'reply', detail: 'handover' };
  }
}

async function stopNotInterested(enrollment: Enrollment, lead: EngineLead, summary: string, lastInboundAt: Date, now: Date): Promise<void> {
  await save(enrollment, { lastInboundAt });
  await stopEnrollment(enrollment, 'The lead is not interested', 'NOT_INTERESTED', now);
  await prisma.leadActivity.create({
    data: {
      leadId: lead.id,
      type: 'NOTE',
      title: 'Not interested (reply to AI Sales Rep)',
      description: summary,
      metadata: { source: 'ai-rep', enrollmentId: enrollment.id } as Prisma.InputJsonValue,
    },
  });
}

const canClose = (settings: Settings) => settings.convertMode === 'ASK' || settings.convertMode === 'AUTO';

/** What the lead said on the phone is read like a reply, and answered by email: meeting times, an answer, or a later contact. */
async function afterCall(enrollment: Enrollment, lead: EngineLead, settings: Settings, now: Date): Promise<EngineResult> {
  const call = await prisma.aiRepCall.findFirst({
    where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, status: 'COMPLETED', resultHandledAt: { not: null }, startedAt: { gte: enrollment.startedAt } },
    orderBy: { startedAt: 'desc' },
  });
  // The plan's own next step comes after this one, whatever is decided now.
  const plan = resolvePlan(settings);
  const next = plan.custom ? plan.steps[planPosition(enrollment, true)]?.channel ?? 'EMAIL' : 'EMAIL';
  const settle = async (result: EngineResult) => {
    await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId, nextActionType: AFTER_CALL }, data: { nextActionType: next } });
    return result;
  };
  const lines = (Array.isArray(call?.transcript) ? call.transcript : []) as Array<{ speaker?: string; text?: string }>;
  const spoken = lines.filter((l) => l?.speaker === 'lead' && l.text).map((l) => l.text).join('\n').slice(-6000);
  if (call && lead.email?.trim() && (spoken || call.summary)) {
    const category = call.salesOutcome === 'MEETING_REQUESTED' ? 'meeting_request' : call.salesOutcome === 'INTERESTED' ? 'interested' : 'other';
    const at = enrollment.lastInboundAt ?? enrollment.startedAt; // a call does not mark any email as read
    const heard: FoundReply = {
      id: `call:${call.id}`,
      subject: 'our call',
      bodyText: `(Said on the phone on ${call.startedAt.toISOString().slice(0, 10)})\n${call.summary ? `(Summary: ${call.summary.slice(0, 1500)})\n` : ''}${spoken}`,
      at,
      matchedBy: 'ADDRESS',
      fromAddress: lead.email,
    };
    const guardCfg: GuardSettings = { ...guardSettings(settings), answeringLead: true };
    const done = await thinkAndAct({
      enrollment, lead, settings, replies: [heard], batchIds: [], category, summary: call.summary || 'They spoke with the AI on the phone', guardCfg,
      timeZone: await resolveTimeZone(enrollment.tenantId, lead), now, planned: null, phone: spoken,
      offerMeeting: async () => {
        const step = await bookingStep({
          enrollment, lead, settings, channel: 'EMAIL', now, replyKey: heard.id, replyText: spoken, category: 'meeting_request',
          guards: { email: guardCfg, message: messageGuardSettings(settings) }, save: (patch) => save(enrollment, patch),
        });
        return step.handled ? { outcome: 'reply', detail: step.detail } : null;
      },
    });
    if (done) return settle(done);
  }
  // Nothing at all is known about what was said: that is no reason to stop, the plan goes on.
  if (fullAutopilot(settings) && lead.email?.trim() && !spoken && !call?.summary) {
    await save(enrollment, { nextActionAt: addWorkingDays(now, AUTO_REPLY_PAUSE_WORKING_DAYS, guardSettings(settings), await resolveTimeZone(enrollment.tenantId, lead)) });
    return settle({ outcome: 'waiting', detail: 'plan_goes_on' });
  }
  const summary = call?.summary || 'No summary was written';
  await handOver(enrollment, lead, `had a phone call that needs a person: ${summary}`, { channel: 'CALL', callStep: false, ...(call?.salesOutcome === 'UNCLEAR' ? {} : { outcome: 'INTERESTED' as const }) });
  if (call?.salesOutcome !== 'UNCLEAR') await createOwnerTask(enrollment, lead, summary);
  return settle({ outcome: 'waiting', detail: 'handover' });
}

const readingAfterEnd = new Map<string, Promise<void>>();

/**
 * For an ending outside this file (a call result): reads the emails still unread, as readAfterEnd does. The caller need not
 * wait for it (a webhook must answer quickly): whoever looks at the run next does.
 */
export function readEmailsAfterEnd(tenantId: string, enrollmentId: string): Promise<void> {
  const work = (async () => {
    const enrollment = await prisma.aiRepEnrollment.findFirst({ where: { id: enrollmentId, tenantId, status: { in: ['COMPLETED', 'STOPPED'] } } });
    if (!enrollment) return;
    const lead = (await prisma.lead.findFirst({ where: { id: enrollment.leadId, tenantId }, select: LEAD_SELECT })) as EngineLead | null;
    if (!lead) return;
    const settings = await getSettings(tenantId);
    await readAfterEnd(enrollment, lead, settings, () => findNewReplies(enrollment, lead, { byThread: settings.threadMatchEnabled === true }));
  })()
    .catch((error) => {
      logger.warn('[AI Rep] could not read the emails left after the run ended', { enrollmentId, error: (error as Error).message });
    })
    .finally(() => readingAfterEnd.delete(enrollmentId));
  readingAfterEnd.set(enrollmentId, work);
  return work;
}

/** The newest reply first; earlier ones follow, marked as context. */
function replyText(replies: FoundReply[]): string {
  const newest = replies[replies.length - 1];
  const earlier = replies.slice(0, -1);
  let text = `Subject: ${newest.subject}\n${newest.bodyText}`;
  if (earlier.length) {
    text +=
      '\n\n--- Earlier messages from the same lead (context only) ---\n' +
      earlier.map((r) => `${r.matchedBy === 'THREAD' && newest.matchedBy !== 'THREAD' ? '(written by someone else in this email thread)\n' : ''}Subject: ${r.subject}\n${r.bodyText}`).join('\n---\n');
  }
  return text.slice(0, MAX_CONTEXT_REPLY_CHARS);
}

/**
 * D3: emails still unread when the run has just ended: the ones held back behind the lead's own reply, or waiting while a
 * text message was handled. A finished run is never checked again, so they are read now: linked to the lead, logged, the
 * owner told, and a request to stop blocks further email. Nothing is sent and the run keeps its status and outcome.
 */
async function readAfterEnd(
  enrollment: Enrollment,
  lead: EngineLead,
  settings: Settings,
  unread: () => Promise<FoundReply[]>,
  alreadyRead?: Map<string, ReplyClassification>,
): Promise<void> {
  const tenantId = enrollment.tenantId;
  try {
    const row = await prisma.aiRepEnrollment.findFirst({ where: { id: enrollment.id, tenantId }, select: { status: true } });
    if (row?.status !== 'COMPLETED' && row?.status !== 'STOPPED') return;
    const replies = await unread();
    if (!replies.length) return;
    await fillEmptyBodies(tenantId, replies);
    const knowledge = settings.knowledge as AiRepKnowledge;
    const sent = await sentContext(enrollment);
    // Each one is read by itself: a request to stop must not be hidden by a later message.
    const ours = await ownSentTexts(tenantId, lead.id);
    const stoppers = new Map<string, FoundReply>();
    const failed: string[] = [];
    let shown = { reply: replies[replies.length - 1], result: null as ReplyClassification | null };
    for (const reply of replies) {
      const from = reply.fromAddress.trim().toLowerCase();
      if (stoppers.has(from)) continue;
      let result = alreadyRead?.get(reply.id);
      if (!result) {
        const text = replyText([{ ...reply, bodyText: stripOurQuotes(reply.bodyText, ours) }]);
        result = await classifyReply(tenantId, { reply: text, sent, knowledge });
        if (result.category === 'unsubscribe') await blockAfterStop(tenantId, lead.email, reply.fromAddress);
        // The run is over, so a failed read sets no pause: the next contact of this lead reads it at once.
        await recordRead(tenantId, lead.id, reply, result, new Date(0), text.length < MAX_REPLY_CHARS);
      }
      if (notRead(result)) failed.push(reply.id);
      if (result.category === 'unsubscribe') {
        stoppers.set(from, reply);
        shown = { reply, result };
      } else if (reply === shown.reply) shown.result = result;
    }
    // The stop is recorded first: it matters more than the history.
    if (stoppers.size) {
      if (lead.email) await outreachService.suppress(tenantId, lead.email, 'UNSUBSCRIBED', 'ai-rep');
      for (const reply of stoppers.values()) await outreachService.suppress(tenantId, reply.fromAddress, 'UNSUBSCRIBED', 'ai-rep');
    }
    const threadIds = replies.filter((r) => r.matchedBy === 'THREAD').map((r) => r.id);
    if (threadIds.length) await prisma.email.updateMany({ where: { tenantId, id: { in: threadIds }, leadId: null }, data: { leadId: lead.id } });
    const { reply, result } = shown;
    const other = reply.matchedBy === 'THREAD';
    const who = other ? `${reply.fromAddress || 'another address'}, linked by the email thread` : reply.fromAddress;
    const stopped = stoppers.size ? ' Asked to stop: no more email will be sent.' : '';
    const unreadable = failed.length ? ' The AI could not read it: check whether it asks to stop.' : '';
    await logEvent(enrollment, 'REPLY_RECEIVED', `${leadName(lead)} replied: ${result?.summary || 'A message arrived'} (from ${who}, after the AI had finished).${stopped}`, {
      channel: 'EMAIL',
      emailId: reply.id,
      metadata: {
        category: result?.category ?? 'other',
        confident: result?.confident ?? false,
        afterEnd: true,
        ...(threadIds.length ? { linkedByThread: threadIds.length } : {}),
        ...(other ? { matchedBy: 'THREAD', fromAddress: reply.fromAddress.slice(0, 320) } : {}),
      },
    });
    await notifyOwner(
      enrollment,
      threadIds.length ? `Someone else also wrote about ${leadName(lead)}` : `${leadName(lead)} also wrote`,
      `An email arrived that the AI does not answer: it has finished with this lead. Please read it.${stopped}${unreadable}`,
    );
    if (failed.length) await markTold(tenantId, failed);
  } catch (error) {
    // The run has ended and must stay as it is, so this is not recorded as a failure of the enrollment.
    logger.warn('[AI Rep] could not read the emails left after the run ended', { enrollmentId: enrollment.id, error: (error as Error).message });
  }
}

/**
 * Only the newest email of a batch is classified with the others as context, so a request to stop in an earlier one would
 * be lost. Each earlier one is read on its own first. A request to stop ends the run; a message that cannot be read holds
 * everything until it can. Null when the batch can be handled as usual.
 */
async function stopAmongUnread(
  enrollment: Enrollment,
  lead: EngineLead,
  settings: Settings,
  batch: FoundReply[],
  unread: FoundReply[],
  now: Date,
): Promise<EngineResult | null> {
  const others = batch.slice(0, -1);
  if (!others.length) return null;
  const tenantId = enrollment.tenantId;
  const input = gateInput(enrollment, lead, settings, now);
  const known = await readChecks(tenantId, batch.map((r) => r.id));
  const verdict = (id: string) => known.find((row) => row.emailId === id)?.verdict;
  const open = (reply: FoundReply) => ['UNREADABLE', 'TOO_LONG'].includes(verdict(reply.id) ?? 'UNREADABLE');
  const first = await readUnread(input, others.filter(open).reverse(), known);
  const read = first.results;
  let stop = Boolean(first.stop) || others.some((r) => verdict(r.id) === 'STOP');
  const retryAt = first.waiting.length ? new Date(Math.min(...first.waiting.map((d) => d.getTime()))) : null;
  const newest = batch[batch.length - 1];
  // Another email holds the reply back: the newest is still read for a stop, so that one email never hides another.
  if (!stop && retryAt && !verdict(newest.id) && ![...read.values()].some(modelUnavailable)) {
    const also = await readUnread(input, [newest], known);
    also.results.forEach((value, id) => read.set(id, value));
    stop = Boolean(also.stop);
  }
  if (!stop && !retryAt) return first.left ? waitForReading(enrollment, new Date(now.getTime() + 60_000)) : null;
  await assertLease(enrollment);
  if (stop) {
    // The addresses are blocked already; readAfterEnd records every unread message and tells the owner.
    if (lead.email) await outreachService.suppress(tenantId, lead.email, 'UNSUBSCRIBED', 'ai-rep');
    await stopEnrollment(enrollment, 'The lead asked not to be emailed again', 'OPTED_OUT', now);
    await readAfterEnd(enrollment, lead, settings, async () => unread, read);
    return { outcome: 'reply', detail: 'unsubscribe' };
  }
  await holdUnread(input, retryAt as Date, first.holding);
  await tellReplyWaiting(input, batch[batch.length - 1].at);
  return waitForReading(enrollment, retryAt as Date);
}

async function handleReplies(
  enrollment: Enrollment,
  lead: EngineLead,
  settings: Settings,
  replies: FoundReply[],
  now: Date,
): Promise<EngineResult> {
  const knowledge = settings.knowledge as AiRepKnowledge;
  const newest = replies[replies.length - 1];
  const lastInboundAt = newest.at;
  // D3: the newest reply came from another address and was linked by its thread headers (a colleague, a personal account).
  // Nothing the AI does by itself may rest on such a reply (answer, booking, call, phone or time zone): a person takes over.
  const otherSender = newest.matchedBy === 'THREAD';
  // When the lead wrote too, only the lead's own words decide and are acted on.
  const deciding = otherSender ? replies : replies.filter((r) => r.matchedBy !== 'THREAD');
  await fillEmptyBodies(enrollment.tenantId, replies);
  const input = gateInput(enrollment, lead, settings, now);
  // The model was down the last time this email was tried: not before its time, so an outage costs little.
  const before = await readState(enrollment.tenantId, newest.id);
  if (!before.decided && before.nextTryAt && before.nextTryAt.getTime() > now.getTime()) {
    await tellReplyWaiting(input, newest.at);
    return waitForReading(enrollment, before.nextTryAt);
  }
  // Our own quoted email and footer are not the sender's words.
  const ours = await ownSentTexts(enrollment.tenantId, lead.id);
  const theirs = (reply: FoundReply): FoundReply => ({ ...reply, bodyText: stripOurQuotes(reply.bodyText, ours) });
  const whole = replyText([theirs(newest)]).length < MAX_REPLY_CHARS;
  const gaps = settings.knowledgeGapsEnabled === true;
  const result: ReplyClassification = await classifyReply(enrollment.tenantId, {
    reply: replyText(deciding.map(theirs)),
    sent: await sentContext(enrollment),
    knowledge,
    ...(gaps ? { gaps } : {}),
  });
  // A person decided to go on without this email: it still cannot be read, so it is passed over.
  if (before.decided && notRead(result)) {
    await recordRead(enrollment.tenantId, lead.id, newest, result, now);
    // The others that came with it are still answered or passed to a person.
    if (replies.length > 1) return handleReplies(enrollment, lead, settings, replies.slice(0, -1), now);
    await assertLease(enrollment);
    await save(enrollment, { lastInboundAt });
    return { outcome: 'reply', detail: 'passed_unread' };
  }
  // An outage holds the email and tries again; it does not hand every lead to a person.
  if (modelUnavailable(result)) {
    const retryAt = (await recordRead(enrollment.tenantId, lead.id, newest, result, now)) ?? new Date(now.getTime() + 5 * 60_000);
    await assertLease(enrollment);
    await holdUnread(input, retryAt, [newest.id]);
    await tellReplyWaiting(input, newest.at);
    return waitForReading(enrollment, retryAt);
  }
  if (result.category === 'unsubscribe') await blockAfterStop(enrollment.tenantId, lead.email, newest.matchedBy === 'THREAD' ? newest.fromAddress : '');
  await recordRead(enrollment.tenantId, lead.id, newest, result, now, whole);
  /** D4: the classifier's unanswered question, for the hand-overs below that happen because an answer is missing. */
  const missing = gapCandidate(result.unansweredQuestion, { knowledge, lead, reply: deciding.map((r) => `${r.subject}\n${r.bodyText}`).join('\n') });
  const threadIds = replies.filter((r) => r.matchedBy === 'THREAD').map((r) => r.id);
  const fromNote = otherSender ? ` (from ${newest.fromAddress || 'another address'}, linked by the email thread)` : '';
  const summary = (result.summary || 'The lead replied') + fromNote;
  await assertLease(enrollment); // before the first write of the reply path (the event, the lead's temperature)
  await logEvent(enrollment, 'REPLY_RECEIVED', `${leadName(lead)} replied: ${summary}`, {
    channel: 'EMAIL',
    emailId: newest.id,
    metadata: {
      category: result.category,
      confident: result.confident,
      ...(threadIds.length ? { linkedByThread: threadIds.length } : {}),
      ...(otherSender ? { matchedBy: 'THREAD', fromAddress: newest.fromAddress.slice(0, 320) } : {}),
    },
  });
  // Thread-matched replies are linked to the lead in the mailbox too (only when not linked to anything else already).
  if (threadIds.length) {
    await prisma.email.updateMany({ where: { tenantId: enrollment.tenantId, id: { in: threadIds }, leadId: null }, data: { leadId: lead.id } });
  }

  // Someone else also wrote in the thread before the lead did: the AI acts on the lead's words, a person reads the other.
  if (!otherSender && threadIds.length) {
    await notifyOwner(enrollment, `Someone else also wrote about ${leadName(lead)}`, 'A message from another address is in the same email thread. The AI does not answer it: please read it.');
  }

  if (!otherSender) await fillLeadDetails(enrollment, lead, true);
  const planned = await requestedCall(enrollment);
  const timeZone = await resolveTimeZone(enrollment.tenantId, lead);
  const guardCfg: GuardSettings = { ...guardSettings(settings), answeringLead: true };
  // A reply makes an answer that was still waiting for its sending time out of date. A colleague's away message does not:
  // the lead is still waiting for that answer.
  // In full autopilot no other message from a colleague does either: nobody else would answer the lead.
  const keepAnswer = otherSender && fullAutopilot(settings) && Boolean(waitingAnswer(enrollment));
  if (waitingAnswer(enrollment) && !keepAnswer && !(otherSender && result.category === 'out_of_office')) await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: { pendingDraft: Prisma.DbNull } });

  const meetingStep = async (category: string, choose?: 'only' | 'skip'): Promise<EngineResult | null> => {
    const step = await bookingStep({
      enrollment,
      lead,
      settings,
      channel: 'EMAIL',
      now,
      replyKey: newest.id,
      replyText: newest.bodyText,
      category,
      choose,
      guards: { email: guardCfg, message: messageGuardSettings(settings) },
      save: (patch) => save(enrollment, { lastInboundAt, ...patch }),
    });
    return step.handled ? { outcome: 'reply', detail: step.detail } : null;
  };

  const meetingCategory = !otherSender && (result.category === 'interested' || result.category === 'meeting_request' || result.category === 'other');
  // Times were offered: first see whether the reply picks one.
  const choosing = meetingCategory && readOffered(enrollment.offeredSlots, now).length > 0;
  // With closing on, a reply that picks none may be the yes to buying: it is thought about before other times are offered.
  const thinkFirst = choosing && canClose(settings);
  if (choosing) {
    const booked = await meetingStep(result.category, thinkFirst ? 'only' : undefined);
    if (booked) return booked;
  }
  if (!otherSender && result.category !== 'unsubscribe' && result.category !== 'out_of_office') {
    const done = await thinkAndAct({
      enrollment, lead, settings, replies: deciding, batchIds: replies.map((r) => r.id), category: result.category, summary, guardCfg, timeZone, now, planned,
      offerMeeting: () => (thinkFirst ? meetingStep('meeting_request', 'skip') : choosing ? Promise.resolve(null) : meetingStep('meeting_request')),
    });
    if (done) return done;
  }

  // Full autopilot: somebody else in the thread is not answered, but nothing waits for them either, unless it is one of the
  // three things a person must see (or it could not be read).
  if (otherSender && fullAutopilot(settings) && enrollment.status === 'ACTIVE' && !notRead(result) && ['interested', 'meeting_request', 'question', 'wrong_person', 'other'].includes(result.category)) {
    const decision = await decideReply({
      enrollment, lead, knowledge, reply: `(Written by someone else in the thread, not by the lead)\n${replyText(deciding)}`, replyIds: replies.map((r) => r.id),
      category: result.category, channel: 'EMAIL', canCall: false, meetingsAutomatic: false, now, full: true,
    });
    if (decision) {
      if (decision.personNeeded) {
        await handOver(enrollment, lead, `${PERSON_REASON[decision.personNeeded]}${fromNote}: ${decision.thinking || summary}`, { lastInboundAt, personNeeded: decision.personNeeded });
        return { outcome: 'reply', detail: 'handover' };
      }
      await assertLease(enrollment);
      // The next planned email is not sent on top of what they just wrote.
      const earliest = addWorkingDays(now, AUTO_REPLY_PAUSE_WORKING_DAYS, guardCfg, timeZone);
      await save(enrollment, { lastInboundAt, ...(!planned && !keepAnswer && enrollment.nextActionAt && enrollment.nextActionAt.getTime() < earliest.getTime() ? { nextActionAt: earliest } : {}) });
      await notifyOwner(enrollment, `Someone else wrote about ${leadName(lead)}`, `${summary}. The AI does not answer other people and goes on with the lead.`);
      return { outcome: 'reply', detail: 'other_sender' };
    }
  }

  // Full autopilot: whether a complaint or a legal matter is in it is not known, so the plain rules may not answer either.
  if (!otherSender && fullAutopilot(settings) && enrollment.status === 'ACTIVE' && !['unsubscribe', 'not_interested', 'out_of_office'].includes(result.category)) {
    const hot = result.category === 'interested' || result.category === 'meeting_request';
    await handOver(enrollment, lead, `replied, and the AI could not work out an answer: ${summary}`, { lastInboundAt, gapQuestion: settings.knowledgeGapsEnabled === true ? missing : null, ...(hot ? { outcome: 'INTERESTED' as const } : {}) });
    if (hot) await createOwnerTask(enrollment, lead, summary);
    if (notRead(result)) await markTold(enrollment.tenantId, [newest.id]);
    return { outcome: 'reply', detail: 'handover' };
  }

  // The AI could not think it through (or the lead is not being worked): the plain rules.
  if (meetingCategory && (!choosing || thinkFirst)) {
    if (result.category !== 'other') await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { temperature: 'HOT' } });
    const step = await meetingStep(result.category, thinkFirst ? 'skip' : undefined);
    if (step) return step;
  }

  switch (result.category) {
    case 'interested':
    case 'meeting_request': {
      await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { temperature: 'HOT' } });
      const reason = result.category === 'meeting_request' ? `wants a meeting: ${summary}` : `is interested: ${summary}`;
      await handOver(enrollment, lead, reason, { outcome: 'INTERESTED', lastInboundAt, gapQuestion: missing });
      await createOwnerTask(enrollment, lead, summary);
      return { outcome: 'reply', detail: result.category };
    }

    case 'question': {
      // An approved answer goes to the lead's address, so none is kept for a question that came from another one.
      const draft = result.answer && !otherSender
        ? ({ subject: result.answer.subject, bodyText: result.answer.body, kind: 'REPLY' } as Prisma.InputJsonValue)
        : undefined;
      const autoAnswers = await countAutoAnswers(enrollment, fullAutopilot(settings) ? await countedSince(enrollment) : undefined);
      const mostAnswers = fullAutopilot(settings) ? FULL_MAX_ANSWERS : MAX_AUTO_ANSWERS;
      let reason = '';
      if (otherSender) reason = `asked a question from another address (a person answers): ${summary}`;
      else if (!result.answer || !result.confident) reason = `asked something the AI could not answer for sure: ${summary}`;
      else if (autoAnswers >= mostAnswers) reason = `asked another question (the AI answers at most ${mostAnswers}): ${summary}`;
      else if (enrollment.status !== 'ACTIVE') reason = `asked a question while the AI was not working this lead: ${summary}`;

      if (!reason) {
        const guard = await allowed(settings, guardCfg, enrollment, lead, now);
        if (guard.ok) {
          await assertLease(enrollment);
          const sent = await sendAsOwner(enrollment, lead, { subject: result.answer!.subject, bodyText: result.answer!.body });
          const earliest = addWorkingDays(now, AUTO_REPLY_PAUSE_WORKING_DAYS, guardCfg, timeZone);
          const next =
            enrollment.nextActionAt && enrollment.nextActionAt.getTime() > earliest.getTime() ? enrollment.nextActionAt : earliest;
          await save(enrollment, { lastInboundAt, lastActionAt: now, nextActionAt: planned?.at ?? next });
          await logEvent(enrollment, 'AUTO_REPLIED', `AI Sales Rep answered ${leadName(lead)}'s question: ${result.answer!.subject}`, {
            channel: 'EMAIL',
            emailId: sent.id,
            metadata: { question: summary },
          });
          return { outcome: 'reply', detail: 'auto_replied' };
        }
        if ('block' in guard) {
          await logEvent(enrollment, 'SKIPPED', `AI Sales Rep did not answer: ${guard.reason}`, { metadata: { reason: guard.reason } });
          if (guard.block === 'STOP') {
            await save(enrollment, { lastInboundAt });
            await stopEnrollment(enrollment, guard.reason, (guard.outcome as AiRepOutcome) ?? null, now);
            return { outcome: 'reply', detail: 'blocked' };
          }
        }
        if ('retryAt' in guard && fullAutopilot(settings)) {
          await save(enrollment, { lastInboundAt, nextActionAt: guard.retryAt, pendingDraft: { kind: 'ANSWER_LATER', subject: result.answer!.subject, bodyText: result.answer!.body, thinking: summary, ...(planned ? { callAt: planned.at.toISOString() } : {}) } });
          return { outcome: 'reply', detail: 'answer_scheduled' };
        }
        // Not allowed to send now (hours, limits) or mailbox missing: a person answers instead.
        reason = `asked a question that could not be answered right now: ${summary}`;
      }
      // A limit, the sending hours or the mailbox is not a missing answer.
      const unanswered = otherSender || !result.answer || !result.confident;
      await handOver(enrollment, lead, reason, { draft, lastInboundAt, gapQuestion: unanswered ? missing : null });
      return { outcome: 'reply', detail: 'handover' };
    }

    case 'out_of_office': {
      // D3: an away message from another address (a colleague in the thread) says nothing about the lead: the plan goes on.
      if (otherSender) {
        await save(enrollment, { lastInboundAt });
        return { outcome: 'reply', detail: 'out_of_office_other' };
      }
      if (planned) {
        // An automatic away message does not undo a call the lead asked for.
        await save(enrollment, { lastInboundAt });
        return { outcome: 'reply', detail: 'out_of_office' };
      }
      const next = addWorkingDays(now, OUT_OF_OFFICE_WORKING_DAYS, guardCfg, timeZone);
      // An away message read after a newer text from the lead ("next month") must not bring the next contact forward.
      const newerText =
        messagingOn(settings) &&
        (await prisma.aiRepMessage.findFirst({
          where: { tenantId: enrollment.tenantId, leadId: lead.id, direction: 'INBOUND', createdAt: { gt: lastInboundAt } },
          select: { id: true },
        }));
      if (newerText && enrollment.nextActionAt && enrollment.nextActionAt.getTime() >= next.getTime()) {
        await save(enrollment, { lastInboundAt });
        return { outcome: 'reply', detail: 'out_of_office' };
      }
      await save(enrollment, { lastInboundAt, nextActionAt: next });
      await logEvent(enrollment, 'RESCHEDULED', `${leadName(lead)} is away; next email moved to ${next.toISOString().slice(0, 10)}`, {
        channel: 'EMAIL',
        metadata: { nextActionAt: next.toISOString() },
      });
      return { outcome: 'reply', detail: 'out_of_office' };
    }

    case 'not_interested': {
      await stopNotInterested(enrollment, lead, summary, lastInboundAt, now);
      return { outcome: 'reply', detail: 'not_interested' };
    }

    case 'unsubscribe': {
      if (lead.email) await outreachService.suppress(enrollment.tenantId, lead.email, 'UNSUBSCRIBED', 'ai-rep');
      // D3: the person who asked wrote from another address, so that one is never emailed either.
      if (otherSender && newest.fromAddress) await outreachService.suppress(enrollment.tenantId, newest.fromAddress, 'UNSUBSCRIBED', 'ai-rep');
      await save(enrollment, { lastInboundAt });
      await stopEnrollment(enrollment, 'The lead asked not to be emailed again', 'OPTED_OUT', now);
      return { outcome: 'reply', detail: 'unsubscribe' };
    }

    case 'wrong_person':
    case 'other':
    default: {
      const reason = result.category === 'wrong_person' ? `says they are the wrong person: ${summary}` : `replied: ${summary}`;
      await handOver(enrollment, lead, reason, { lastInboundAt, gapQuestion: result.category === 'wrong_person' ? null : missing });
      // The hand-over tells the owner about an email the AI could not read.
      if (notRead(result)) await markTold(enrollment.tenantId, [newest.id]);
      return { outcome: 'reply', detail: result.category };
    }
  }
}

/** When the email after `sentCount` emails is due; after the last one, the last gap again so the close can happen. */
export function nextStepTime(settings: Settings, sentCount: number, now: Date): Date {
  const gaps = numberArray(settings.stepGapDays, [0, 3, 7, 12]);
  let days: number;
  if (sentCount < settings.emailSteps && sentCount < gaps.length) {
    days = gaps[sentCount] - (gaps[sentCount - 1] ?? 0);
  } else {
    const n = Math.min(settings.emailSteps, gaps.length);
    days = n >= 2 ? gaps[n - 1] - gaps[n - 2] : FALLBACK_LAST_GAP_DAYS;
  }
  return new Date(now.getTime() + Math.max(days, 0) * DAY);
}

/** A guard "not now" or "blocked" on a scheduled step. A chosen product is kept. */
async function guardStop(
  enrollment: Enrollment,
  lead: EngineLead,
  guard: Exclude<GuardResult, { ok: true }>,
  now: Date,
): Promise<EngineResult> {
  const keep = { product: enrollment.product, productReason: enrollment.productReason };
  if ('retryAt' in guard) {
    await save(enrollment, { ...keep, nextActionAt: guard.retryAt });
    return { outcome: 'retry_later', detail: guard.retryAt.toISOString() };
  }
  await logEvent(enrollment, 'SKIPPED', `AI Sales Rep skipped ${leadName(lead)}: ${guard.reason}`, {
    metadata: { reason: guard.reason, block: guard.block },
  });
  if (guard.block === 'STOP') {
    await stopEnrollment(enrollment, guard.reason, (guard.outcome as AiRepOutcome) ?? null, now);
  } else {
    await save(enrollment, { ...keep, status: 'PAUSED', stopReason: guard.reason });
  }
  return { outcome: 'blocked', detail: guard.reason };
}

/** Calls are on, the plan has a call step and the lead has a number that can be dialled. */
function callsCanReach(settings: Settings, lead: EngineLead): boolean {
  if (!settings.callsEnabled) return false;
  const plan = resolvePlan(settings);
  return plan.custom && plan.steps.some((step) => step.channel === 'CALL') && Boolean(leadCallNumber(lead));
}

/** A re-engaged lead that may not be contacted: the run stops, and an opt-out is recorded as one. */
async function stopReengaged(enrollment: Enrollment, blocked: string, now: Date): Promise<EngineResult> {
  const optedOut = /do not contact|do-not-email|opted out/i.test(blocked);
  await stopEnrollment(enrollment, blocked, optedOut ? 'OPTED_OUT' : null, now);
  return { outcome: 'blocked', detail: blocked };
}

async function run(enrollment: Enrollment, now: Date): Promise<EngineResult> {
  // 1. Load.
  // A run that lost its lease checks before the first write of each path (call results, replies, the product event,
  // the call step); every save and every send checks again at the moment it happens.
  const settings = await getSettings(enrollment.tenantId);
  if (!settings.enabled || settings.paused) {
    // The AI cannot act, so a wake-up for an answer must not stay due (it would be picked again at every tick): it is
    // cleared, and the reply check finds the unanswered message when the AI is back (handleInboundMessages reads rows, not the wake-up).
    await save(enrollment, enrollment.messageDueAt ? { messageDueAt: null } : {});
    return { outcome: 'disabled' };
  }

  const lead = (await prisma.lead.findFirst({
    where: { id: enrollment.leadId, tenantId: enrollment.tenantId },
    select: LEAD_SELECT,
  })) as EngineLead | null;

  // 2. Stop checks.
  if (!lead) {
    // The timeline row cannot be written for a deleted lead, so only the event is recorded.
    await save(enrollment, { status: 'STOPPED', stopReason: 'The lead no longer exists', endedAt: now, nextActionAt: null });
    await prisma.aiRepEvent.create({
      data: {
        enrollmentId: enrollment.id,
        tenantId: enrollment.tenantId,
        leadId: enrollment.leadId,
        type: 'STOPPED',
        summary: 'AI Sales Rep stopped: the lead no longer exists',
      },
    });
    return { outcome: 'stopped', detail: 'lead_missing' };
  }
  if (lead.doNotContact) {
    await stopEnrollment(enrollment, 'Lead is marked do not contact', 'OPTED_OUT', now);
    return { outcome: 'stopped', detail: 'do_not_contact' };
  }
  if ((CLOSED_LEAD_STATUSES as readonly string[]).includes(lead.status)) {
    await stopEnrollment(enrollment, `Lead status is ${lead.status}`, null, now);
    return { outcome: 'stopped', detail: 'closed_status' };
  }
  await ensureResearch(enrollment, lead, settings, now, false); // what is stored already
  // Missing details the address or the phone number already tell (free: no model is asked here).
  if (settings.callsEnabled || messagingOn(settings)) await fillLeadDetails(enrollment, lead);
  const email = (lead.email || '').trim();
  // A lead with a dialable phone and no email is worked by phone when calls are on and the plan has a CALL step:
  // its email steps are skipped, its call steps run. Without calls, a lead with no email is unreachable as before.
  const phoneOnly = !email && (callsCanReach(settings, lead) || messagesCanReach(settings, resolvePlan(settings), lead));
  if (!email && !phoneOnly) {
    await stopEnrollment(enrollment, 'Lead has no email address', 'UNREACHABLE', now);
    return { outcome: 'stopped', detail: 'no_email' };
  }
  if (email && (await outreachService.isSuppressed(enrollment.tenantId, email))) {
    await stopEnrollment(enrollment, 'Email address is on the do-not-email list', 'OPTED_OUT', now);
    return { outcome: 'stopped', detail: 'suppressed' };
  }

  // 2b. A call that is still open: nothing else happens until it has a result. Only looked up
  // when calls are on (or this enrollment is waiting on a call), so email-only tenants never read call rows.
  if (settings.callsEnabled || enrollment.nextActionType === 'CALL') {
    const open = await handleOpenCall(enrollment, now);
    if (open) return { outcome: open.outcome as EngineOutcome, detail: open.detail };
  }

  // 2c. WhatsApp and SMS from the lead. Only looked up when messaging is on (or a message is waiting), so tenants
  // without messaging never read message rows. A lead's refusal in free words is handled here, before anything is sent.
  if (messagingOn(settings) || enrollment.messageDueAt) {
    const inbound = await handleInboundMessages(enrollment, lead, settings, now);
    if (inbound) {
      await readAfterEnd(enrollment, lead, settings, () => findNewReplies(enrollment, lead, { byThread: settings.threadMatchEnabled === true }));
      return { outcome: inbound.outcome as EngineOutcome, detail: inbound.detail };
    }
  }

  // 3. Replies. Never send a scheduled step in the same run as a reply.
  const replies = await findNewReplies(enrollment, lead, { byThread: settings.threadMatchEnabled === true });
  if (replies.length) {
    const batch = nextReplyBatch(replies);
    const stopped = await stopAmongUnread(enrollment, lead, settings, batch, replies, now);
    if (stopped) return stopped;
    const handled = await handleReplies(enrollment, lead, settings, batch, now);
    await readAfterEnd(enrollment, lead, settings, async () => replies.slice(batch.length));
    return handled;
  }

  // 4. Status gate.
  if (enrollment.status !== 'ACTIVE') {
    await save(enrollment, {});
    return { outcome: 'waiting', detail: enrollment.status };
  }

  // 5. Due?
  if (enrollment.nextActionAt && enrollment.nextActionAt.getTime() > now.getTime()) {
    await save(enrollment, {});
    return { outcome: 'not_due' };
  }

  // 5a. Before anything planned: an email that asks to stop and was not acted on (held back, after an earlier run, ...).
  const gate = await stopGate(gateInput(enrollment, lead, settings, now));
  if (!gate.ok) return guardStop(enrollment, lead, gate, now);

  // 5b. An answer to the lead that waited for the sending hours goes before any planned step.
  const answer = waitingAnswer(enrollment);
  if (answer) {
    const cfg: GuardSettings = { ...guardSettings(settings), answeringLead: true };
    const allowed = await check(cfg, enrollment, lead, now);
    if (!allowed.ok) return guardStop(enrollment, lead, allowed, now);
    await sendAnswer(enrollment, lead, answer, cfg, await resolveTimeZone(enrollment.tenantId, lead), now, {}, answer.callAt);
    return { outcome: 'sent', detail: 'answer' };
  }

  // 5c. The phone call that just ended with an interested lead: the AI takes the next step from what they said.
  if (enrollment.nextActionType === AFTER_CALL) return afterCall(enrollment, lead, settings, now);

  // 5d. The message after the meeting got no answer: a person decides what happens now.
  if (enrollment.nextActionType === MEETING_WAIT) {
    await save(enrollment, { status: 'COMPLETED', endedAt: now, nextActionAt: null });
    await logEvent(enrollment, 'COMPLETED', `AI Sales Rep finished with ${leadName(lead)}: no answer after the meeting`, { metadata: { outcome: enrollment.outcome } });
    await notifyOwner(enrollment, `No answer from ${leadName(lead)} after the meeting`, 'The AI asked how it went and got no answer. Please decide the next step.');
    return { outcome: 'completed' };
  }

  // 6. Finished? (the plan: a stored multi-channel plan, or one built from emailSteps / stepGapDays)
  const plan = resolvePlan(settings);
  const position = planPosition(enrollment, plan.custom);
  const totalEmails = plan.custom ? emailCount(plan.steps) : settings.emailSteps;
  if (plan.custom ? position >= plan.steps.length : enrollment.step >= settings.emailSteps) {
    await save(enrollment, {
      status: 'COMPLETED',
      outcome: 'NO_RESPONSE',
      stopReason: null,
      endedAt: now,
      nextActionAt: null,
      reengageAllowed: await reengageAllowedAfterRun(enrollment, settings),
    });
    await prisma.lead.updateMany({
      where: { id: lead.id, tenantId: enrollment.tenantId, status: { in: ['NEW', 'CONTACTED'] } },
      data: { status: 'NO_RESPONSE' },
    });
    await logEvent(enrollment, 'COMPLETED', `AI Sales Rep finished with ${leadName(lead)}: no reply after ${enrollment.step} emails`, {
      metadata: { outcome: 'NO_RESPONSE' },
    });
    return { outcome: 'completed' };
  }

  // Phase 4 D5: a lead that was started again is checked once more before every planned contact.
  const reengaged = isReengagedRun(enrollment);
  if (reengaged) {
    const blocked = await reengageBlockedNow(enrollment, lead, now);
    if (blocked) {
      return stopReengaged(enrollment, blocked, now);
    }
  }

  // A call the lead asked for is a promise: it goes before the allowance and before whatever was planned here.
  const promised = plan.custom && (await requestedCall(enrollment));
  // The day's AI allowance is used up: nothing planned starts before it begins again. Replies were handled above.
  if (!promised && (await readUsage('tokens', enrollment.tenantId)) >= agentConfig.limits.repTokensPerTenantPerDay) {
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
    await save(enrollment, { nextActionAt: at });
    await logEvent(enrollment, 'RESCHEDULED', `AI Sales Rep waits with ${leadName(lead)}: today's AI allowance for this workspace is used up. It goes on tomorrow`, { metadata: { reason: 'ai_allowance', at: at.toISOString() } });
    return { outcome: 'not_due', detail: 'ai_allowance' };
  }

  await ensureResearch(enrollment, lead, settings, now, true);

  if (promised) {
    const asked = plan.steps.map((s, i): AiRepPlanStep => (i === position ? { channel: 'CALL', day: s.day } : s));
    await fillLeadDetails(enrollment, lead, true);
    const result = await runCallStep(enrollment, lead, settings, asked, position, now, true);
    return { outcome: result.outcome as EngineOutcome, detail: result.detail };
  }
  if (plan.steps[position]?.channel === 'CALL' && settings.callsEnabled) await fillLeadDetails(enrollment, lead, true);

  // 6a. Think before acting: is the planned contact still the best next move for this lead?
  let focus = '';
  const plannedStep = plan.steps[position];
  // Approve first: nothing may go out before the owner approved the first email, so that step is not changed.
  // The first step of a re-engaged run is not changed either.
  // A call planned for the first day is the owner's choice: a new lead is phoned while they still remember asking.
  const fixed = (settings.mode === 'APPROVE_FIRST' && enrollment.step === 0) || (reengaged && position === 0) || (plannedStep?.channel === 'CALL' && plannedStep.day === 0);
  const pointless = plannedStep?.onlyIf === 'LAST_CALL_UNANSWERED' && !(await lastCallUnanswered(enrollment));
  const channels = plannedStep && !fixed && !pointless ? await possibleChannels(enrollment, lead, settings, plan.custom, now) : [];
  // A planned channel that is not possible is skipped by its own step, with the reason; it does not become one more email.
  if (plannedStep && channels.includes(plannedStep.channel)) {
    const decision = await decideStep({
      enrollment,
      lead,
      knowledge: settings.knowledge as AiRepKnowledge,
      planned: plannedStep.channel,
      position,
      contactsLeft: plan.steps.length - position,
      channels,
      now,
      ...(fullAutopilot(settings) ? { full: true } : {}),
    });
    if (decision) {
      await assertLease(enrollment);
      const { move, thinking } = decision;
      if (move === 'HAND_OVER') {
        await handOver(enrollment, lead, thinking || 'a person is needed for the next step');
        return { outcome: 'waiting', detail: 'handover' };
      }
      const at = new Date(now.getTime() + decision.waitDays * DAY);
      if (!decision.again) {
        const what = move === 'WAIT' ? `wait until ${at.toISOString().slice(0, 10)} before contacting` : { EMAIL: 'email', CALL: 'call', SMS: 'send an SMS to', WHATSAPP: 'send a WhatsApp message to' }[move];
        await logEvent(enrollment, 'DECIDED', `AI Sales Rep decided to ${what} ${leadName(lead)}${thinking ? `: ${thinking}` : ''}`, {
          ...(move === 'WAIT' ? {} : { channel: move }),
          metadata: { move, position, planned: plannedStep.channel, thinking, focus: decision.focus },
        });
      }
      if (move === 'WAIT') {
        await save(enrollment, { nextActionAt: at });
        return { outcome: 'not_due', detail: 'ai_waits' };
      }
      focus = decision.focus;
      if (move !== plannedStep.channel) {
        const replaced: AiRepPlanStep = { channel: move, day: plannedStep.day, ...(move === 'SMS' || move === 'WHATSAPP' ? { purpose: 'FOLLOW_UP' as const } : {}) };
        plan.steps = plan.steps.map((s, i) => (i === position ? replaced : s));
      }
    }
  }

  // 6b. A call step is handled by the call engine (it has its own guard).
  if (plan.custom && plan.steps[position]?.channel === 'CALL') {
    const result = await runCallStep(enrollment, lead, settings, plan.steps, position, now);
    return { outcome: result.outcome as EngineOutcome, detail: result.detail };
  }

  // 6b2. A WhatsApp or SMS step: its own channel choice and guard.
  const stepChannel = plan.custom ? plan.steps[position]?.channel : undefined;
  if (stepChannel === 'WHATSAPP' || stepChannel === 'SMS') {
    const result = await runMessageStep(enrollment, lead, settings, plan.steps, position, now);
    return { outcome: result.outcome as EngineOutcome, detail: result.detail };
  }

  // 6c. No email address (a lead worked by phone): an email step cannot happen, so it is skipped with a reason.
  // The same for a personal address the owner does not allow, when the lead can be phoned.
  const personal = Boolean(email) && !settings.allowPersonalEmails && isPersonalEmail(email) && callsCanReach(settings, lead);
  if (phoneOnly || personal) {
    const next = nextPlanAction(plan.steps, position, now);
    await save(enrollment, {
      product: enrollment.product,
      productReason: enrollment.productReason,
      planStep: position + 1,
      nextActionType: next.channel,
      nextActionAt: next.at,
    });
    await logEvent(enrollment, 'SKIPPED', `AI Sales Rep skipped the email to ${leadName(lead)}: ${personal ? 'it is a personal address, and those are switched off in Settings' : 'the lead has no email address'}, so the plan continues by phone`, {
      channel: 'EMAIL',
      metadata: { reason: personal ? 'personal_email' : 'no_email' },
    });
    return { outcome: 'skipped', detail: personal ? 'personal_email' : 'no_email' };
  }

  // 7. Guard. This first check only reads the tenant's daily limit (a used-up
  // limit means "not now" before any model call) and does not count against it:
  // the email may end up as a draft waiting for approval, or the write may fail.
  const guard = await check({ ...guardSettings(settings), consumeTenantLimit: false }, enrollment, lead, now);
  if (!guard.ok) return guardStop(enrollment, lead, guard, now);

  const knowledge = settings.knowledge as AiRepKnowledge;

  // 8. Product.
  let chosenProduct: { product: string; reason: string } | null = null;
  if (!enrollment.product) {
    // Kept on the object and stored with the next save (or the failure record), so the lease is held until the run ends.
    // The timeline event is written after the email is written, once the lease has been checked.
    const chosen = await chooseProduct(enrollment.tenantId, knowledge, lead);
    enrollment.product = chosen.product;
    enrollment.productReason = chosen.reason || null;
    chosenProduct = chosen;
  }

  // 9. Write.
  // The calls of this run, so an email after a call can mention it (facts only, from the stored result).
  const calls = settings.callsEnabled
    ? await prisma.aiRepCall.findMany({
        where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, resultHandledAt: { not: null }, startedAt: { gte: enrollment.startedAt } },
        orderBy: { startedAt: 'asc' },
        take: 5,
        select: { status: true, startedAt: true, durationSeconds: true, summary: true, nextAction: true, salesOutcome: true },
      })
    : [];
  // Phase 4 D2: the first email may use one of the owner's two intro versions (null when the intro test is off).
  const intro = enrollment.step === 0 && !reengaged ? await introForFirstEmail(enrollment) : null;
  // Stored before anything can fail, so every retry (the model, the mailbox, "not now") uses the same version. It counts as
  // a send in the report only once the email has gone.
  if (intro) {
    await assertLease(enrollment);
    const assigned = { introVariant: intro.variant, introTestId: intro.testId };
    await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: assigned });
    Object.assign(enrollment, assigned);
  } else if (enrollment.step === 0 && !reengaged && enrollment.introVariant) {
    // Stored by a failed attempt, and the test is off now: this email does not contain that version.
    await assertLease(enrollment);
    const cleared = { introVariant: null, introTestId: null };
    await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: cleared });
    Object.assign(enrollment, cleared);
  }
  const writerSettings = {
    knowledge,
    emailSteps: Math.max(totalEmails, enrollment.step + 1),
    calls,
    introApproach: intro?.text,
    reengageEnabled: settings.reengageEnabled === true,
    ...(focus ? { focus } : {}),
  };
  const write = (extra?: string) => writeStepEmail(enrollment, lead, { ...writerSettings, ...(extra ? { extraInstruction: extra } : {}) });
  // Research puts words from a website in front of the writer: its email is checked like every answer (prices, links, never-say).
  const fits = (email: { subject: string; bodyText: string }) =>
    settings.researchEnabled !== true || Boolean(safeMessage(`${email.subject}\n${stripClosing(email.bodyText)}`, knowledge, `${knowledgeText(knowledge)}\n${intro?.text ?? ''}`));
  const first = await writeReengageEmail(enrollment, write);
  const { repeatedSubject } = first;
  let written = first.email;
  if (!fits(written) && fullAutopilot(settings)) {
    written = await write('Your last version could not be sent: it had a price, number, offer, link or topic that is not in the business knowledge. Write it without any of those.');
  }
  if (chosenProduct) {
    await assertLease(enrollment);
    await logEvent(enrollment, 'PRODUCT_CHOSEN', `AI Sales Rep chose to pitch ${chosenProduct.product}`, {
      metadata: { product: chosenProduct.product, reason: chosenProduct.reason },
    });
  }

  const draft = { subject: written.subject, bodyText: written.bodyText, bodyHtml: written.bodyHtml, kind: 'STEP', stopPromise: written.stopPromise };
  if (!fits(written)) {
    await handOver(enrollment, lead, 'the next email has a price, an offer, a link or a topic that is not in the business knowledge, so it was not sent. Please check it', {
      draft,
      data: { product: enrollment.product, productReason: enrollment.productReason },
    });
    return { outcome: 'waiting', detail: 'handover' };
  }
  if (repeatedSubject && !fullAutopilot(settings)) {
    await handOver(enrollment, lead, 'the new email repeats the subject of an earlier one, so it was not sent', {
      draft,
      data: { product: enrollment.product, productReason: enrollment.productReason },
    });
    return { outcome: 'waiting', detail: 'handover' };
  }

  // 10. Approve or send.
  if (settings.mode === 'APPROVE_FIRST' && enrollment.step === 0) {
    await save(enrollment, {
      product: enrollment.product,
      productReason: enrollment.productReason,
      status: 'PENDING_APPROVAL',
      pendingDraft: draft,
    });
    await logEvent(enrollment, 'DRAFT_READY', `AI Sales Rep wrote the first email to ${leadName(lead)}: waiting for approval`, {
      channel: 'EMAIL',
      metadata: { subject: written.subject, ...introEventMetadata(intro) },
    });
    await notifyOwner(
      enrollment,
      'AI Sales Rep draft waiting for approval',
      `The first email to ${leadName(lead)} is ready. Approve it to send.`,
    );
    return { outcome: 'draft_ready' };
  }

  // Right before sending: the guard again, this time counting the send against the tenant's daily limit.
  const sendGuard = await allowed(settings, guardSettings(settings), enrollment, lead, now);
  if (!sendGuard.ok) return guardStop(enrollment, lead, sendGuard, now);
  // Phase 4 D5: an opt-out by text or WhatsApp can arrive while the email is being written.
  if (reengaged) {
    const blocked = await reengageBlockedNow(enrollment, lead, now);
    if (blocked) return stopReengaged(enrollment, blocked, now);
  }

  await assertLease(enrollment); // a run that lost its lease while writing must not send
  const sent = await sendAsOwner(enrollment, lead, { subject: written.subject, bodyText: written.bodyText });

  // 11. After a send: save the new step first so a later failure can never re-send it.
  const stepNumber = enrollment.step + 1;
  const after = plan.custom ? nextPlanAction(plan.steps, position, now) : null;
  await save(enrollment, {
    product: enrollment.product,
    productReason: enrollment.productReason,
    step: stepNumber,
    lastActionAt: now,
    nextActionAt: after ? after.at : nextStepTime(settings, stepNumber, now),
    ...(after ? { planStep: position + 1, nextActionType: after.channel } : {}),
    pendingDraft: Prisma.DbNull,
  });
  await logEvent(enrollment, 'EMAIL_SENT', `AI Sales Rep sent email ${stepNumber} of ${Math.max(totalEmails, stepNumber)} to ${leadName(lead)}: ${written.subject}`, {
    channel: 'EMAIL',
    emailId: sent.id,
    metadata: { step: stepNumber, subject: written.subject, stopPromise: written.stopPromise, ...introEventMetadata(intro) },
  });
  await prisma.lead.updateMany({
    where: { id: lead.id, tenantId: enrollment.tenantId, status: 'NEW' },
    data: { status: 'CONTACTED' },
  });
  return { outcome: 'sent', detail: sent.id };
}

async function recordFailure(enrollment: Enrollment, error: unknown, now: Date): Promise<void> {
  const message = (error instanceof Error ? error.message : 'Unknown error').replace(/\s+/g, ' ').slice(0, MAX_ERROR_CHARS);
  const failures = (enrollment.failureCount ?? 0) + 1;
  const pause = failures >= MAX_FAILURES;
  // Notify once, when this failure is the one that pauses the lead; a row already
  // paused by errors (checked again for replies every few minutes) stays quiet.
  const notify = pause && (failures === MAX_FAILURES || enrollment.status !== 'PAUSED');
  try {
    await save(enrollment, {
      product: enrollment.product,
      productReason: enrollment.productReason,
      failureCount: failures,
      nextActionAt: new Date(now.getTime() + RETRY_AFTER_ERROR_MINUTES * MINUTE),
      ...(pause ? { status: 'PAUSED', stopReason: `Paused after ${failures} errors in a row` } : {}),
    });
  } catch (saveError) {
    logger.error('[AI Rep] could not record failure', { enrollmentId: enrollment.id, error: (saveError as Error).message });
  }
  try {
    await logEvent(enrollment, 'ERROR', `AI Sales Rep error: ${message}`, { metadata: { failures } });
  } catch (logError) {
    logger.error('[AI Rep] could not log error event', { enrollmentId: enrollment.id, error: (logError as Error).message });
  }
  if (notify) {
    await notifyOwner(
      enrollment,
      'AI Sales Rep paused a lead',
      `The AI Sales Rep hit ${failures} errors in a row on this lead and paused it. Last error: ${message}`,
      'WARNING',
    );
  }
}

/** Process one enrollment. Errors after loading are recorded on the enrollment, not thrown. */
export async function processEnrollment(id: string, now: Date = new Date()): Promise<EngineResult> {
  const enrollment = await prisma.aiRepEnrollment.findUnique({ where: { id } });
  if (!enrollment) return { outcome: 'missing' };
  attachLease(enrollment);
  if (enrollment.status === 'COMPLETED' || enrollment.status === 'STOPPED') {
    await readingAfterEnd.get(id);
    if (enrollment.leaseUntil) await save(enrollment, {});
    return { outcome: 'finished' };
  }
  try {
    return await run(enrollment, now);
  } catch (error) {
    if (error instanceof LeaseLostError) {
      // Another run owns the enrollment now: this one sent and saved nothing and must not write a failure either.
      logger.warn('[AI Rep] run stopped: its lease was taken over', { enrollmentId: id });
      return { outcome: 'waiting', detail: 'lease_lost' };
    }
    logger.warn('[AI Rep] enrollment failed', { enrollmentId: id, error: (error as Error)?.message });
    await recordFailure(enrollment, error, now);
    return { outcome: 'error', detail: error instanceof Error ? error.message : undefined };
  }
}

export const aiRepEngine = { processEnrollment };
