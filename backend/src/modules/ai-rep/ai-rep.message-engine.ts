// WhatsApp and SMS in the engine: the plan's message steps, and the lead's inbound messages.
// Order inside a step: choose the channel, write the words, send through the guard (sendGuarded), save the new
// position BEFORE anything else can fail, then log. A lease is checked before the first write of each path and
// again inside every send.

import { gapCandidate, recordGap } from './ai-rep.gaps';
import { answersSince, countedSince, fixedAnswer, FULL_MAX_ANSWERS, FULL_MAX_TEXTS_PER_DAY, fullAutopilot, PERSON_REASON, tellMeeting, tellTeam } from './ai-rep.autopilot';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';

import { bookingActive, bookingStep, readOffered } from './booking/booking.engine';
import { callFactsFor, callsOpen, guardSettings, planCall } from './ai-rep.engine';
import { localLabel, prepareCall, requestedCall, SOON_MS } from './ai-rep.call-request';
import { leadAgreed, storedClosing, makeClient } from './ai-rep.convert';
import { fillLeadDetails, keepDetails, learnFromReply } from './ai-rep.lead-details';
import { laterDraft } from './ai-rep.feedback';
import { decideReply } from './ai-rep.reply-brain';
import { assertLease } from './ai-rep.lease';
import { Enrollment, handOver, createOwnerTask, leadName, notifyOwner, save, stopEnrollment } from './ai-rep.actions';
import { logEvent } from './ai-rep.events';
import { addWorkingDays, resolveTimeZone } from './ai-rep.guard';
import { chooseMessageChannel } from './ai-rep.message-channel';
import { MessageGuardSettings } from './ai-rep.message-guard';
import { classifyMessage, cleanAnswer, ConversationLine } from './ai-rep.message-replies';
import { fillVariables, messageFacts, renderSms, renderTemplate } from './ai-rep.message-text';
import { nextPlanAction } from './ai-rep.plan';
import { getSettings } from './ai-rep.settings';
import { AiRepKnowledge, AiRepOutcome, AiRepPlanStep } from './ai-rep.types';
import { chooseProduct } from './ai-rep.writer';
import { sendGuarded, wentOut } from './messaging/messaging-send';
import { stopGate } from './ai-rep.stop-gate';
import { suppressLeadNumbers } from './messaging/messaging-health';
import type { MessagingChannel } from './messaging/messaging-connection';

type Settings = Awaited<ReturnType<typeof getSettings>>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SKIP_UNANSWERED = ['NO_ANSWER', 'BUSY', 'VOICEMAIL'];
const RETRY_MINUTES = 15;
/** Automatic answers to one lead in one rolling day, across both channels. */
export const MAX_AUTO_ANSWERS_PER_DAY = 4;
/** A reply is composed after the lead stops writing for this long, but never later than this after the first message. */
const QUIET_MS = 20_000;
const MAX_BATCH_WAIT_MS = 120_000;
/** An answer that cannot be sent for this long (hours, limits) is not worth sending: a person takes over. */
const MAX_ANSWER_DELAY_MS = 20 * HOUR;
const OUT_OF_OFFICE_WORKING_DAYS = 3;
const AUTO_REPLY_PAUSE_WORKING_DAYS = 2;
const MAX_BATCH = 20;
/** Numbers of one lead asked at the provider in one step (phone and mobile). */
const MAX_NUMBERS_PER_STEP = 2;
/** Provider errors (account, rate limit) on one lead's plan messages in a day, after which the step is given up. */
const MAX_ERRORS_PER_DAY = 8;
const MAX_ERROR_DELAY_MINUTES = 6 * 60;

export interface MessageLead {
  id: string;
  tenantId: string;
  firstName: string | null;
  lastName: string | null;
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
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  propertyAddress?: string | null;
  smsConsent?: boolean | null;
  whatsappConsent?: boolean | null;
}

export interface MessageEngineResult {
  outcome: 'skipped' | 'sent' | 'retry_later' | 'blocked' | 'reply' | 'waiting' | 'error';
  detail?: string;
}

/** The guard's view of the settings row. */
export function messageGuardSettings(s: Settings): MessageGuardSettings {
  return {
    enabled: s.enabled,
    paused: s.paused,
    smsEnabled: s.smsEnabled,
    whatsappEnabled: s.whatsappEnabled,
    smsIndiaDltConfirmed: s.smsIndiaDltConfirmed,
    requireMessagingConsent: s.requireMessagingConsent,
    messageStart: s.messageStart,
    messageEnd: s.messageEnd,
    sendDays: Array.isArray(s.sendDays) && s.sendDays.every((d) => typeof d === 'number') ? (s.sendDays as number[]) : [1, 2, 3, 4, 5],
    maxMessagesPerLeadPerDay: s.maxMessagesPerLeadPerDay,
    maxMessagesPerDay: s.maxMessagesPerDay,
  };
}

export const messagingOn = (s: Settings): boolean => s.smsEnabled || s.whatsappEnabled;

/** True when the plan has a WhatsApp or SMS step, messaging is on, and the lead has a number. */
export function messagesCanReach(settings: Settings, plan: { custom: boolean; steps: AiRepPlanStep[] }, lead: MessageLead): boolean {
  return (
    messagingOn(settings) &&
    plan.custom &&
    plan.steps.some((s) => s.channel === 'WHATSAPP' || s.channel === 'SMS') &&
    Boolean((lead.mobileNo || lead.phone || '').trim())
  );
}

async function leaveStep(enrollment: Enrollment, steps: AiRepPlanStep[], position: number, now: Date, extra: Prisma.AiRepEnrollmentUpdateManyMutationInput = {}) {
  const next = nextPlanAction(steps, position, now);
  await save(enrollment, {
    product: enrollment.product,
    productReason: enrollment.productReason,
    planStep: position + 1,
    nextActionType: next.channel,
    nextActionAt: next.at,
    ...extra,
  });
}

async function skipStep(enrollment: Enrollment, lead: MessageLead, steps: AiRepPlanStep[], position: number, now: Date, channel: string, reason: string): Promise<MessageEngineResult> {
  await assertLease(enrollment);
  await leaveStep(enrollment, steps, position, now);
  await logEvent(enrollment, 'SKIPPED', `AI Sales Rep skipped the ${channel === 'SMS' ? 'SMS' : 'WhatsApp message'} to ${leadName(lead)}: ${reason}`, { channel, metadata: { reason } });
  return { outcome: 'skipped', detail: reason };
}

export async function lastCallUnanswered(enrollment: Enrollment): Promise<boolean> {
  const call = await prisma.aiRepCall.findFirst({
    where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, resultHandledAt: { not: null }, startedAt: { gte: enrollment.startedAt } },
    orderBy: { startedAt: 'desc' },
    select: { status: true },
  });
  return Boolean(call && SKIP_UNANSWERED.includes(call.status));
}

/** One WhatsApp or SMS step of the plan. */
export async function runMessageStep(
  enrollment: Enrollment,
  lead: MessageLead,
  settings: Settings,
  steps: AiRepPlanStep[],
  position: number,
  now: Date,
): Promise<MessageEngineResult> {
  const step = steps[position];
  const purpose = step.purpose ?? 'FOLLOW_UP';
  const planChannel = step.channel;
  const guardCfg = messageGuardSettings(settings);

  if (step.onlyIf === 'LAST_CALL_UNANSWERED' && !(await lastCallUnanswered(enrollment))) {
    return skipStep(enrollment, lead, steps, position, now, planChannel, 'the last call was answered, or there was no call');
  }

  // WhatsApp when possible, else SMS, else skip. A step written for SMS only is sent by SMS only.
  const choice = await chooseMessageChannel(
    step.channel === 'SMS' ? { ...guardCfg, whatsappEnabled: false } : guardCfg,
    enrollment.tenantId,
    lead,
    purpose,
    now,
  );
  if (choice.channel === null) {
    // A paused channel recovers by itself: wait for it. Everything else is a reason to skip this step.
    if (/paused/i.test(choice.reason)) {
      await assertLease(enrollment);
      await save(enrollment, { product: enrollment.product, productReason: enrollment.productReason, nextActionType: planChannel, nextActionAt: new Date(now.getTime() + RETRY_MINUTES * MINUTE) });
      return { outcome: 'retry_later', detail: 'channel_paused' };
    }
    return skipStep(enrollment, lead, steps, position, now, planChannel, choice.reason);
  }

  const knowledge = settings.knowledge as AiRepKnowledge;
  await assertLease(enrollment); // before the first write of the step (the product event, the attempt row)
  if (!enrollment.product && purpose !== 'MISSED_CALL') {
    const chosen = await chooseProduct(enrollment.tenantId, knowledge, lead);
    enrollment.product = chosen.product;
    enrollment.productReason = chosen.reason || null;
    await logEvent(enrollment, 'PRODUCT_CHOSEN', `AI Sales Rep chose to pitch ${chosen.product}`, { metadata: { product: chosen.product, reason: chosen.reason } });
  }

  const facts = await messageFacts(enrollment, lead, enrollment.product);
  let body: string;
  let template: { id: string; contentSid: string; variables: string[] } | undefined;
  if (choice.channel === 'WHATSAPP') {
    const values = fillVariables(choice.template.variables, facts);
    const stored = await prisma.aiRepWhatsAppTemplate.findFirst({ where: { id: choice.template.id, tenantId: enrollment.tenantId }, select: { preview: true } });
    body = renderTemplate(stored?.preview, choice.template.name, values);
    template = { id: choice.template.id, contentSid: choice.template.contentSid, variables: values };
  } else {
    body = renderSms(purpose, facts, knowledge);
  }

  // A number the provider refuses is ended for this step: the lead's other number is tried once, in this same run,
  // and the same number is never asked twice (a refusal that is not a "bad number" code leaves the number unmarked,
  // so it is excluded here instead).
  const tried: string[] = [];
  let result: Awaited<ReturnType<typeof sendGuarded>>;
  for (;;) {
    result = await sendGuarded({
      tenantId: enrollment.tenantId,
      settings: guardCfg,
      lead,
      enrollment,
      channel: choice.channel,
      purpose: 'PLAN',
      body,
      template,
      // The same plan step of the same run is the same message, however often this code runs (a refused attempt gives its key back).
      idempotencyKey: `${enrollment.id}:${enrollment.startedAt.getTime()}:s${position}:${choice.channel}`,
      excludeNumbers: tried,
      now,
    });
    if (result.status === 'refused' && (result.kind === 'NUMBER' || result.kind === 'OPT_OUT') && result.to && !tried.includes(result.to) && tried.length < MAX_NUMBERS_PER_STEP) {
      tried.push(result.to);
      continue;
    }
    break;
  }

  const where = choice.channel === 'SMS' ? 'SMS' : 'WhatsApp message';
  // Only a message that went out (or may have) finishes the step; a repeat that finds a refused message is not one.
  if (result.status === 'duplicate' && !wentOut(result)) {
    await save(enrollment, { product: enrollment.product, productReason: enrollment.productReason, nextActionType: planChannel, nextActionAt: new Date(now.getTime() + RETRY_MINUTES * MINUTE) });
    return { outcome: 'retry_later', detail: 'earlier_attempt_failed' };
  }
  switch (result.status) {
    case 'sent':
    case 'unconfirmed':
    case 'duplicate': {
      // The step is saved first: whatever fails afterwards, it is never sent again.
      await leaveStep(enrollment, steps, position, now, { lastActionAt: now });
      if (result.status !== 'duplicate') {
        await logEvent(enrollment, 'MESSAGE_SENT', `AI Sales Rep sent a ${where} to ${leadName(lead)}`, {
          channel: choice.channel,
          metadata: { messageId: result.message.id, purpose, status: result.status, ...(template ? { templateId: template.id } : {}) },
        });
      }
      await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId, status: 'NEW' }, data: { status: 'CONTACTED' } });
      return { outcome: 'sent', detail: result.message.id };
    }
    case 'not_now':
      await save(enrollment, { product: enrollment.product, productReason: enrollment.productReason, nextActionType: planChannel, nextActionAt: result.retryAt });
      return { outcome: 'retry_later', detail: result.retryAt.toISOString() };
    case 'error': {
      // Back-off, and a bound: each error doubles the wait (15 minutes, 30, 60 ... at most 6 hours), and a lead whose
      // step keeps meeting provider errors is given up on with the reason, so nothing is asked of the provider for ever.
      const failed = await prisma.aiRepMessage.count({
        where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, direction: 'OUTBOUND', kind: 'PLAN', channel: choice.channel, status: 'FAILED', createdAt: { gte: new Date(now.getTime() - 24 * HOUR) } },
      });
      if (failed >= MAX_ERRORS_PER_DAY) return skipStep(enrollment, lead, steps, position, now, choice.channel, `the provider kept refusing it (${result.reason})`);
      const waitMs = Math.min(MAX_ERROR_DELAY_MINUTES, RETRY_MINUTES * 2 ** Math.max(0, failed - 1)) * MINUTE;
      const retryAt = new Date(Math.max(result.retryAt.getTime(), now.getTime() + waitMs));
      await save(enrollment, { product: enrollment.product, productReason: enrollment.productReason, nextActionType: planChannel, nextActionAt: retryAt });
      return { outcome: 'retry_later', detail: result.reason };
    }
    case 'block': {
      await logEvent(enrollment, 'SKIPPED', `AI Sales Rep did not message ${leadName(lead)}: ${result.reason}`, { channel: choice.channel, metadata: { reason: result.reason, block: true } });
      if (result.outcome) {
        await stopEnrollment(enrollment, result.reason, result.outcome as AiRepOutcome, now);
      } else {
        await save(enrollment, { product: enrollment.product, productReason: enrollment.productReason, status: 'PAUSED', stopReason: result.reason });
      }
      return { outcome: 'blocked', detail: result.reason };
    }
    case 'refused':
      // Every number of the lead has been tried (or is on the stop list), or the refusal is about the message or the
      // window, which waiting cannot fix: the step ends with the reason and the plan moves on.
      return skipStep(enrollment, lead, steps, position, now, choice.channel, result.reason);
    case 'skip':
    default:
      return skipStep(enrollment, lead, steps, position, now, choice.channel, result.reason);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Inbound messages
// ---------------------------------------------------------------------------------------------------------------

/**
 * When the answer to a batch of inbound messages is composed: after the lead has been quiet for 20 seconds, but not
 * before the first message's own random delay, and never later than two minutes after the first message.
 */
export function readyAt(first: { createdAt: Date; answerAfter: Date | null }, newest: { createdAt: Date }): Date {
  const settle = Math.max((first.answerAfter ?? first.createdAt).getTime(), newest.createdAt.getTime() + QUIET_MS);
  return new Date(Math.min(settle, first.createdAt.getTime() + MAX_BATCH_WAIT_MS));
}

async function history(tenantId: string, leadId: string, channel: MessagingChannel, before: Date): Promise<ConversationLine[]> {
  const rows = await prisma.aiRepMessage.findMany({
    where: { tenantId, leadId, channel, createdAt: { lt: before }, status: { not: 'FAILED' } },
    orderBy: { createdAt: 'desc' },
    take: 8,
    select: { direction: true, body: true },
  });
  return rows.reverse().map((r) => ({ direction: r.direction === 'INBOUND' ? ('INBOUND' as const) : ('OUTBOUND' as const), text: r.body }));
}

/** Clears the wake-up time, but only the one this run saw: a newer message set its own. */
async function clearDue(enrollment: Enrollment): Promise<void> {
  if (!enrollment.messageDueAt) return;
  await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId, messageDueAt: enrollment.messageDueAt }, data: { messageDueAt: null } });
}

async function autoAnswersToday(tenantId: string, leadId: string, now: Date, since?: Date): Promise<number> {
  return prisma.aiRepMessage.count({
    where: { tenantId, leadId, direction: 'OUTBOUND', kind: 'ANSWER', status: { not: 'FAILED' }, createdAt: { gte: new Date(Math.max(now.getTime() - 24 * HOUR, since?.getTime() ?? 0)) } },
  });
}

/**
 * The lead's unanswered WhatsApp and SMS messages. Returns null when there is nothing to do (the run goes on with
 * the plan), or what happened. A lead's refusal in free words is honoured before anything else.
 */
export async function handleInboundMessages(enrollment: Enrollment, lead: MessageLead, settings: Settings, now: Date): Promise<MessageEngineResult | null> {
  const rows = await prisma.aiRepMessage.findMany({
    where: { tenantId: enrollment.tenantId, leadId: lead.id, direction: 'INBOUND', handledAt: null, createdAt: { gte: enrollment.startedAt } },
    orderBy: { createdAt: 'asc' },
    take: MAX_BATCH,
  });
  if (!rows.length) {
    if (enrollment.messageDueAt) {
      await assertLease(enrollment);
      await clearDue(enrollment);
    }
    return null;
  }

  const first = rows[0];
  const newest = rows[rows.length - 1];
  const ready = readyAt(first, newest);
  if (ready.getTime() > now.getTime()) {
    await assertLease(enrollment);
    await save(enrollment, { messageDueAt: ready });
    return { outcome: 'waiting', detail: 'batching' };
  }

  // The newest channel is the one answered on; all unhandled messages (both channels) are read together.
  const channel = newest.channel as MessagingChannel;
  const knowledge = settings.knowledge as AiRepKnowledge;
  const gaps = settings.knowledgeGapsEnabled === true;
  const result = await classifyMessage(enrollment.tenantId, {
    channel,
    messages: rows.filter((r) => r.channel === channel).map((r) => r.body),
    history: await history(enrollment.tenantId, lead.id, channel, first.createdAt),
    knowledge,
    ...(gaps ? { gaps } : {}),
  });
  /** D4: the question nothing answered; the thinking step's value replaces it when that step runs. */
  let asked = result.unansweredQuestion;
  const gapFor = () => gapCandidate(asked, { knowledge, lead, reply: rows.map((r) => r.body).join('\n') });
  const summary = result.summary || 'The lead wrote a message';
  await assertLease(enrollment); // before the first write of the inbound path

  const ids = rows.map((r) => r.id);
  const markHandled = () => prisma.aiRepMessage.updateMany({ where: { id: { in: ids }, tenantId: enrollment.tenantId, handledAt: null }, data: { handledAt: now } });
  const label = channel === 'SMS' ? 'SMS' : 'WhatsApp';
  await fillLeadDetails(enrollment, lead, true);
  const planned = await requestedCall(enrollment);
  let keepCallAt = planned?.at ?? null;
  const timeZone = await resolveTimeZone(enrollment.tenantId, lead);
  const guardCfg = messageGuardSettings(settings);
  // A text message never moves lastInboundAt: that is how far the lead's emails have been read, and an older unread one
  // (a "stop", say) would be skipped.
  const finish = async (data: Prisma.AiRepEnrollmentUpdateManyMutationInput = {}) => {
    await markHandled();
    await clearDue(enrollment);
    await save(enrollment, data);
  };

  // Think first, as a salesperson would: what does the lead want and what is the best next move? Opt-outs and away messages
  // keep their fixed rules, and a reply to offered times is first read as a choice (below).
  const choosing = readOffered(enrollment.offeredSlots, now).length > 0;
  const closes = settings.convertMode === 'ASK' || settings.convertMode === 'AUTO';
  const replyKey = newest.id;
  const full = fullAutopilot(settings);
  let fixed = false;
  let forTeam = false;
  let meetingAsked = false;
  let meetingText: string | null = null;
  const meeting = (choose?: 'only' | 'skip') =>
    bookingStep({
      enrollment, lead, settings, channel, now, replyKey, choose, category: result.category,
      replyText: rows.filter((r) => r.channel === channel).map((r) => r.body).join('\n'),
      guards: { email: guardSettings(settings), message: guardCfg },
      save: (patch) => finish(patch as Prisma.AiRepEnrollmentUpdateManyMutationInput),
    });
  // With closing on, a reply that picks none of the times may be the yes to buying: it is thought about first.
  const thinkFirst = choosing && closes;
  if (thinkFirst && ['interested', 'meeting_request', 'other'].includes(result.category)) {
    const picked = await meeting('only');
    if (picked.handled) return { outcome: 'reply', detail: picked.detail };
  }
  if (enrollment.status === 'ACTIVE' && (!choosing || thinkFirst) && result.category !== 'unsubscribe' && result.category !== 'out_of_office') {
    const decision = await decideReply({
      enrollment,
      lead,
      knowledge,
      reply: rows.map((r) => r.body).join('\n'),
      replyIds: [],
      category: result.category,
      channel,
      messages: (await history(enrollment.tenantId, lead.id, channel, first.createdAt)).map((h) => `${h.direction === 'INBOUND' ? 'Lead' : 'Us'}: ${h.text}`),
      canCall: callsOpen(enrollment, settings),
      calls: callFactsFor(lead, planned, now),
      meetingsAutomatic: settings.bookingEnabled && Boolean(await bookingActive(enrollment.tenantId, enrollment.ownerUserId)),
      now,
      ...(gaps || full ? { gaps: true } : {}),
      ...(full ? { full } : {}),
      ...(closes ? { canClose: true } : {}),
      ...(settings.researchEnabled === true || storedClosing(enrollment.closing) ? { learn: true } : {}),
    });
    if (!decision && full && result.category !== 'not_interested') {
      // Whether a complaint or a legal matter is in it is not known, so the plain rules may not answer either.
      const hot = result.category === 'interested' || result.category === 'meeting_request';
      await finish();
      await handOver(enrollment, lead, `wrote on ${label}, and the AI could not work out an answer: ${summary}`, { channel, gapQuestion: gaps ? gapFor() : null, ...(hot ? { outcome: 'INTERESTED' as const } : {}) });
      if (hot) await createOwnerTask(enrollment, lead, summary);
      return { outcome: 'reply', detail: 'handover' };
    }
    if (decision) {
      asked = decision.unansweredQuestion;
      forTeam = decision.forTeam === true;
      await assertLease(enrollment);
      const thinking = decision.thinking || summary;
      const learned = await learnFromReply(enrollment, lead, { phone: decision.leadPhone, timeZone: decision.leadTimeZone }, rows.map((r) => r.body).join('\n'));
      let reply = decision.message;
      const words = rows.map((r) => r.body).join('\n');
      if (decision.details) await keepDetails(enrollment, lead, decision.details, words, `their ${label} message`);
      let agreedAsk = false;
      if (decision.personNeeded) {
        await finish();
        await handOver(enrollment, lead, `${PERSON_REASON[decision.personNeeded]}: ${thinking}`, { channel, personNeeded: decision.personNeeded });
        return { outcome: 'reply', detail: 'handover' };
      }
      if (decision.move === 'close' && result.category !== 'not_interested') {
        const agreed = await leadAgreed({ enrollment, settings, words: decision.agreedWords ?? '', said: words, now });
        if (agreed.kind === 'ready') {
          if (reply && (await stopGate({ tenantId: enrollment.tenantId, lead, enrollment, settings, now })).ok) {
            const thanks = cleanAnswer(reply, channel, knowledge);
            if (thanks) await sendGuarded({ tenantId: enrollment.tenantId, settings: guardCfg, lead, enrollment, channel, purpose: 'ANSWER', body: thanks, idempotencyKey: `${enrollment.id}:answer:${newest.id}`, now });
          }
          await markHandled();
          await clearDue(enrollment);
          const made = await makeClient(enrollment, agreed.closing, now);
          return { outcome: 'reply', detail: made ? 'converted' : 'handover' };
        }
        if (agreed.kind === 'person') {
          await finish();
          await handOver(enrollment, lead, agreed.reason, { outcome: 'INTERESTED', channel });
          await createOwnerTask(enrollment, lead, agreed.reason);
          return { outcome: 'reply', detail: 'handover' };
        }
        reply = agreed.question;
        agreedAsk = true;
      }
      if (decision.move === 'follow_up_later') {
        const next = new Date(now.getTime() + decision.followUpDays * 24 * HOUR);
        await finish({ nextActionAt: next, ...laterDraft(enrollment, lead) });
        await logEvent(enrollment, 'RESCHEDULED', `AI Sales Rep will contact ${leadName(lead)} again on ${next.toISOString().slice(0, 10)}: ${thinking}`, { channel, metadata: { nextActionAt: next.toISOString(), thinking, cancelsCall: true } });
        return { outcome: 'reply', detail: 'follow_up_later' };
      }
      if (decision.move === 'call' && result.category !== 'not_interested') {
        const request = await prepareCall({ enrollment, lead, settings, otherNumber: learned.otherNumber, callAt: decision.callAt, now });
        if (request.kind === 'person') {
          await finish();
          await handOver(enrollment, lead, `${request.reason}: ${thinking}`, { outcome: 'INTERESTED', channel });
          await createOwnerTask(enrollment, lead, thinking);
          return { outcome: 'reply', detail: 'handover' };
        }
        if (request.kind === 'call') {
          await finish();
          const later = request.at.getTime() - now.getTime() > SOON_MS;
          await planCall(enrollment, lead, settings, thinking, request.at, later ? localLabel(request.at, request.timeZone) : '', {});
          return { outcome: 'reply', detail: 'call_next' };
        }
        reply = full && learned.otherNumber ? request.question : reply ?? request.question; // a number or a place is missing: ask for it
      }
      if (keepCallAt && decision.cancelCall) {
        keepCallAt = null;
        await logEvent(enrollment, 'RESCHEDULED', `${leadName(lead)} no longer wants the planned call: ${thinking}`, { channel: 'CALL', metadata: { cancelsCall: true } });
      }
      // The message goes through the question path below: its limits, hours and "sent once" rules apply.
      let text = cleanAnswer(reply, channel, knowledge);
      const wantsMeeting = decision.move === 'offer_meeting';
      meetingAsked = wantsMeeting;
      meetingText = text;
      if (full && decision.move === 'stop' && result.category !== 'not_interested') {
        Object.assign(result, { category: 'not_interested', summary: thinking });
        await notifyOwner(enrollment, `${leadName(lead)} is not interested`, `The AI stopped: ${thinking}`);
      }
      if (full && !text && result.category !== 'not_interested' && !(wantsMeeting && settings.bookingEnabled)) {
        text = await fixedAnswer(enrollment, lead, wantsMeeting ? 'meeting' : 'question', true);
        fixed = Boolean(text);
      }
      if (result.category !== 'not_interested' && text && (decision.move === 'reply' || agreedAsk || decision.move === 'call' || (wantsMeeting && !settings.bookingEnabled))) {
        if (wantsMeeting || result.category === 'interested' || result.category === 'meeting_request') {
          await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { temperature: 'HOT' } });
        }
        Object.assign(result, { category: 'question', answer: text, confident: true, summary: thinking });
      } else if (wantsMeeting && result.category !== 'not_interested') result.category = 'meeting_request';
    }
  }

  if (result.category === 'interested' || result.category === 'meeting_request' || result.category === 'other') {
    if (result.category !== 'other') await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { temperature: 'HOT' } });
    const step = await meeting(thinkFirst ? 'skip' : undefined);
    if (step.handled) return { outcome: 'reply', detail: step.detail };
    // Full autopilot: no times could be offered, so the lead is asked for one.
    const ask = full && meetingAsked ? meetingText ?? (await fixedAnswer(enrollment, lead, 'meeting', true)) : null;
    if (ask) {
      fixed = !meetingText;
      Object.assign(result, { category: 'question', answer: ask, confident: true });
    }
  }

  switch (result.category) {
    case 'unsubscribe': {
      // In the lead's own words: this channel's number is never messaged again.
      for (const m of new Set(rows.map((r) => `${r.channel}|${r.fromNumber}`))) {
        const [ch, number] = m.split('|');
        // The lead's other numbers on the channel are covered too.
        await suppressLeadNumbers(enrollment.tenantId, ch as MessagingChannel, lead, number, 'inbound-text');
      }
      await logEvent(enrollment, 'OPT_OUT', `${leadName(lead)} asked to stop ${label} messages`, { channel, metadata: { stopAll: result.stopAll } });
      if (result.stopAll) {
        await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { doNotContact: true } });
        await markHandled();
        await clearDue(enrollment);
        await save(enrollment, {});
        await stopEnrollment(enrollment, 'The lead asked not to be contacted again', 'OPTED_OUT', now);
        return { outcome: 'reply', detail: 'stop_all' };
      }
      await finish();
      return { outcome: 'reply', detail: 'unsubscribe' };
    }

    case 'interested':
    case 'meeting_request': {
      await prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId }, data: { temperature: 'HOT' } });
      await markHandled();
      await clearDue(enrollment);
      const reason = result.category === 'meeting_request' ? `wants a meeting: ${summary}` : `is interested: ${summary}`;
      await handOver(enrollment, lead, reason, { outcome: 'INTERESTED', channel, gapQuestion: gapFor() });
      await createOwnerTask(enrollment, lead, summary);
      return { outcome: 'reply', detail: result.category };
    }

    case 'not_interested': {
      await markHandled();
      await clearDue(enrollment);
      await save(enrollment, {});
      await stopEnrollment(enrollment, 'The lead is not interested', 'NOT_INTERESTED', now);
      await prisma.leadActivity.create({
        data: { leadId: lead.id, type: 'NOTE', title: `Not interested (${label} reply to AI Sales Rep)`, description: summary, metadata: { source: 'ai-rep', enrollmentId: enrollment.id } as Prisma.InputJsonValue },
      });
      return { outcome: 'reply', detail: 'not_interested' };
    }

    case 'out_of_office': {
      if (planned) {
        // An automatic away message does not undo a call the lead asked for.
        await finish();
        return { outcome: 'reply', detail: 'out_of_office' };
      }
      const next = addWorkingDays(now, OUT_OF_OFFICE_WORKING_DAYS, guardCfg, timeZone);
      await finish({ nextActionAt: next });
      await logEvent(enrollment, 'RESCHEDULED', `${leadName(lead)} is away; the plan moved to ${next.toISOString().slice(0, 10)}`, { channel, metadata: { nextActionAt: next.toISOString() } });
      return { outcome: 'reply', detail: 'out_of_office' };
    }

    case 'question': {
      let reason = '';
      const since = full ? await countedSince(enrollment) : undefined;
      const mostToday = full ? FULL_MAX_TEXTS_PER_DAY : MAX_AUTO_ANSWERS_PER_DAY;
      if (!result.answer || !result.confident) reason = `asked something the AI could not answer for sure: ${summary}`;
      else if (enrollment.status !== 'ACTIVE') reason = `asked a question while the AI was not working this lead: ${summary}`;
      else if ((await autoAnswersToday(enrollment.tenantId, lead.id, now, since)) >= mostToday) {
        reason = `asked another question (the AI answers at most ${mostToday} a day): ${summary}`;
      } else if (since && (await answersSince(enrollment, since)) >= FULL_MAX_ANSWERS) reason = `wrote again (the AI already answered ${FULL_MAX_ANSWERS} times): ${summary}`;
      if (!reason) {
        const gate = await stopGate({ tenantId: enrollment.tenantId, lead, enrollment, settings, now });
        if (!gate.ok) {
          if ('retryAt' in gate) {
            // The messages stay unhandled and are answered once the email has been read.
            await save(enrollment, { messageDueAt: gate.retryAt });
            return { outcome: 'waiting', detail: 'answer_later' };
          }
          await markHandled();
          await clearDue(enrollment);
          await save(enrollment, {});
          await stopEnrollment(enrollment, gate.reason, gate.outcome, now);
          return { outcome: 'reply', detail: 'blocked' };
        }
        const sent = await sendGuarded({
          tenantId: enrollment.tenantId,
          settings: guardCfg,
          lead,
          enrollment,
          channel,
          purpose: 'ANSWER',
          body: result.answer as string,
          // The newest message of the batch names the answer: it is never sent twice.
          idempotencyKey: `${enrollment.id}:answer:${newest.id}`,
          now,
        });
        if (wentOut(sent)) {
          const earliest = addWorkingDays(now, AUTO_REPLY_PAUSE_WORKING_DAYS, guardCfg, timeZone);
          const nextAt = enrollment.nextActionAt && enrollment.nextActionAt.getTime() > earliest.getTime() ? enrollment.nextActionAt : earliest;
          await finish({ lastActionAt: now, nextActionAt: keepCallAt ?? nextAt });
          if (sent.status !== 'duplicate') {
            const unknown = full ? gapFor() : null;
            const gapId = unknown && gaps ? await recordGap(enrollment.tenantId, unknown) : null;
            if (full && meetingAsked) await tellMeeting(enrollment, lead, rows.map((r) => r.body).join('\n'));
            else if (unknown || fixed || forTeam) await tellTeam(enrollment, lead, unknown, result.summary || summary);
            await logEvent(enrollment, 'AUTO_REPLIED', `AI Sales Rep answered ${leadName(lead)} on ${label}: ${result.summary || summary}`, { channel, metadata: { question: summary, messageId: sent.message.id, ...(fixed ? { fixed: true } : {}), ...(gapId ? { gapId } : {}) } });
          }
          return { outcome: 'reply', detail: 'auto_replied' };
        }
        if (sent.status === 'not_now' && ((full && sent.retryAt.getTime() - now.getTime() > HOUR) || sent.retryAt.getTime() - first.createdAt.getTime() <= MAX_ANSWER_DELAY_MS)) {
          // Outside the hours or at a limit: answered when it opens. The messages stay unhandled. A channel that is broken
          // says "in 15 minutes" again and again, so that is never waited for longer than the usual delay.
          await save(enrollment, { messageDueAt: sent.retryAt });
          return { outcome: 'waiting', detail: 'answer_later' };
        }
        if (sent.status === 'block') {
          await markHandled();
          await clearDue(enrollment);
          await save(enrollment, {});
          await stopEnrollment(enrollment, sent.reason, (sent.outcome as AiRepOutcome) ?? null, now);
          return { outcome: 'reply', detail: 'blocked' };
        }
        reason = `asked a question that could not be answered right now: ${summary}`;
      }
      await markHandled();
      await clearDue(enrollment);
      // A limit, the sending hours or a failed send is not a missing answer.
      await handOver(enrollment, lead, reason, { channel, gapQuestion: !result.answer || !result.confident ? gapFor() : null });
      return { outcome: 'reply', detail: 'handover' };
    }

    case 'wrong_person':
    case 'other':
    default: {
      const reason = result.category === 'wrong_person' ? `says they are the wrong person: ${summary}` : `wrote on ${label}: ${summary}`;
      await markHandled();
      await clearDue(enrollment);
      await handOver(enrollment, lead, reason, { channel, gapQuestion: result.category === 'wrong_person' ? null : gapFor() });
      return { outcome: 'reply', detail: result.category };
    }
  }
}

