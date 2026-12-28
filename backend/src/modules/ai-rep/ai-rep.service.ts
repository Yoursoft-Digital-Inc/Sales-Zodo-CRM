// The AI Sales Rep service: enrol leads, approve a draft, pause / resume / stop /
// take over, and the read side (overview, list, one lead). The engine does the
// scheduled work; this file is what the API, auto-assign and the automation
// action call. Every query carries tenantId; non-admin callers pass `leadWhere`
// so they only see and act on leads they can access.

import { Prisma } from '@prisma/client';
import { stripControl } from './ai-rep.text';
import { prisma } from '../../config/database';
import { eventBus } from '../../common/events/event-bus';
import { logger } from '../../common/utils/logger';
import { BadRequestError, ConflictError, NotFoundError } from '../../common/errors/HttpErrors';
import { mergeWhereWithAccess } from '../../common/access/data-access';
import { logEvent } from './ai-rep.events';
import { guardSettings, nextStepTime } from './ai-rep.engine';
import { leadCallNumber } from './voice/phone';
import { emailCount, nextPlanAction, planPosition, resolvePlan } from './ai-rep.plan';
import { addWorkingDays, check, resolveTimeZone } from './ai-rep.guard';
import { getSettings, knowledgeMissing } from './ai-rep.settings';
import { introEventMetadata } from './ai-rep.intro-test';
import { AiRepStatus, CLOSED_LEAD_STATUSES } from './ai-rep.types';
import { sendAsOwner } from './ai-rep.writer';
import { isReengagedRun, reengageBlockedNow } from './ai-rep.reengage';
import { fullAutopilot } from './ai-rep.autopilot';
import { advance, AFTER_CALL } from './ai-rep.call-results';
import { finishClosing } from './ai-rep.convert';
import { STOPPED_BY_USER, stopEnrollment } from './ai-rep.actions';
import { decideUnreadable, stopGate } from './ai-rep.stop-gate';
import { rearmMessageWakeups } from './ai-rep.wakeups';

const DAY = 24 * 60 * 60_000;
const LEASE_MS = 5 * 60_000;
const MAX_ENROLL_BATCH = 200;
const MAX_LIST_LIMIT = 100;
const DEFAULT_LIST_LIMIT = 25;
const MAX_EVENTS_FOR_LEAD = 50;
const LATEST_EVENTS = 20;
const HUMAN_ANSWER_PAUSE_WORKING_DAYS = 2;
// The enrollment has no column for the status before a pause, so the pause reason
// records it when it matters: a lead handed to a person must go back to the person
// on resume, even when the hand-over left no draft and no outcome.
const PAUSED_REASON = 'Paused by a user';
const PAUSED_WAITING_HUMAN_REASON = 'Paused by a user while it was waiting for a person';

/** Who is calling. `leadWhere` is `access.leadWhere()` for users who do not see every lead. */
export interface ServiceActor {
  userId: string | null;
  leadWhere?: Prisma.LeadWhereInput;
}

export interface EnrollOptions extends ServiceActor {
  /** Auto-assign and automation: no person to fall back on when the lead has no owner. */
  system?: boolean;
  /**
   * Phase 4 D5 (with "system" only): start a finished lead again. Only a run that ended with no response, is marked as
   * allowed and was never started again before; the write is conditional, so two workers cannot both do it.
   */
  reengage?: boolean;
}

export interface EnrollResult {
  leadId: string;
  enrolled: boolean;
  enrollmentId?: string;
  reason?: string;
}

type Enrollment = Prisma.AiRepEnrollmentGetPayload<Record<string, never>>;

const REENROLLABLE: AiRepStatus[] = ['STOPPED', 'COMPLETED'];
const OPEN_STATUSES: AiRepStatus[] = ['PENDING_APPROVAL', 'ACTIVE', 'PAUSED', 'WAITING_HUMAN'];

const leadAccessWhere = (tenantId: string, id: string, leadWhere?: Prisma.LeadWhereInput) =>
  mergeWhereWithAccess<Prisma.LeadWhereInput>({ id, tenantId }, leadWhere as Record<string, unknown> | undefined);

const leadNameOf = (lead: { firstName?: string | null; lastName?: string | null; companyName?: string | null }) =>
  [lead.firstName, lead.lastName].filter(Boolean).join(' ').trim() || lead.companyName || 'the lead';

/** One place that changes an enrollment from here; it always clears the lease. */
async function save(enrollment: Enrollment, data: Prisma.AiRepEnrollmentUpdateManyMutationInput): Promise<void> {
  const patch: Prisma.AiRepEnrollmentUpdateManyMutationInput = { ...data, leaseUntil: null };
  await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: patch });
  Object.assign(enrollment, patch);
}

async function loadEnrollment(tenantId: string, id: string, actor: ServiceActor): Promise<Enrollment> {
  const enrollment = await prisma.aiRepEnrollment.findFirst({ where: { id, tenantId } });
  if (!enrollment) throw new NotFoundError('Enrollment not found');
  if (actor.leadWhere) {
    const visible = await prisma.lead.findFirst({
      where: leadAccessWhere(tenantId, enrollment.leadId, actor.leadWhere),
      select: { id: true },
    });
    if (!visible) throw new NotFoundError('Enrollment not found');
  }
  return enrollment;
}

const LEAD_ID_CHUNK = 5000;

/**
 * Lead ids the actor may see, among leads that have an enrollment. null = no restriction. The enrolled ids are checked
 * against the rep's access in chunks, so no query ever carries more bind values than the database allows (a rep
 * who sees 40,000 enrolled leads is fine); the result travels onward as ONE array value (see overview).
 */
async function visibleLeadIds(tenantId: string, actor: ServiceActor): Promise<string[] | null> {
  if (!actor.leadWhere || Object.keys(actor.leadWhere).length === 0) return null;
  const enrolled = await prisma.aiRepEnrollment.findMany({ where: { tenantId }, select: { leadId: true } });
  const visible: string[] = [];
  for (let i = 0; i < enrolled.length; i += LEAD_ID_CHUNK) {
    const leads = await prisma.lead.findMany({
      where: mergeWhereWithAccess<Prisma.LeadWhereInput>(
        { tenantId, id: { in: enrolled.slice(i, i + LEAD_ID_CHUNK).map((e) => e.leadId) } },
        actor.leadWhere as Record<string, unknown>,
      ),
      select: { id: true },
    });
    for (const l of leads) visible.push(l.id);
  }
  return visible;
}

async function resolveOwner(
  tenantId: string,
  lead: { assignedTo?: { id: string; userId: string } | null },
  options: EnrollOptions,
): Promise<{ userId: string; employeeId: string | null } | null> {
  if (lead.assignedTo?.userId) return { userId: lead.assignedTo.userId, employeeId: lead.assignedTo.id };
  if (options.system || !options.userId) return null;
  const employee = await prisma.employee.findFirst({ where: { tenantId, userId: options.userId }, select: { id: true } });
  return { userId: options.userId, employeeId: employee?.id ?? null };
}

/**
 * Enrol leads. Per lead the answer is "enrolled" or "skipped" with a plain reason.
 * Used by POST /enrollments, auto-assign and the automation action.
 */
async function enroll(tenantId: string, leadIds: string[], options: EnrollOptions): Promise<EnrollResult[]> {
  const ids = Array.from(new Set(leadIds.filter((id) => typeof id === 'string' && id)));
  if (ids.length === 0) throw new BadRequestError('Choose at least one lead');
  if (ids.length > MAX_ENROLL_BATCH) throw new BadRequestError(`You can assign at most ${MAX_ENROLL_BATCH} leads at a time`);

  const skipAll = (reason: string): EnrollResult[] => ids.map((leadId) => ({ leadId, enrolled: false, reason }));

  const reengage = options.reengage === true;
  if (reengage && !options.system) throw new BadRequestError('Only the system can re-engage a lead');

  const settings = await getSettings(tenantId);
  if (!settings.enabled) return skipAll('AI Sales Rep is switched off');
  if (reengage && settings.paused) return skipAll('AI Sales Rep is paused');
  if (reengage && !settings.reengageEnabled) return skipAll('Re-engagement is switched off');
  const missing = knowledgeMissing(settings.knowledge);
  if (missing.length) return skipAll(`Business knowledge is not ready (missing: ${missing.join(', ')})`);

  const callPlan = resolvePlan(settings);
  const callsPlanned = Boolean(settings.callsEnabled) && callPlan.custom && callPlan.steps.some((step) => step.channel === 'CALL');
  const leads = await prisma.lead.findMany({
    where: mergeWhereWithAccess<Prisma.LeadWhereInput>({ tenantId, id: { in: ids } }, options.leadWhere as Record<string, unknown> | undefined),
    select: {
      id: true,
      firstName: true,
      lastName: true,
      companyName: true,
      email: true,
      phone: true,
      mobileNo: true,
      country: true,
      status: true,
      doNotContact: true,
      assignedTo: { select: { id: true, userId: true } },
    },
  });
  const byId = new Map(leads.map((l) => [l.id, l]));
  const existing = await prisma.aiRepEnrollment.findMany({ where: { tenantId, leadId: { in: ids } } });
  const existingByLead = new Map(existing.map((e) => [e.leadId, e]));
  const now = new Date();

  const results: EnrollResult[] = [];
  for (const leadId of ids) {
    const skip = (reason: string) => results.push({ leadId, enrolled: false, reason });
    const lead = byId.get(leadId);
    if (!lead) { skip('Lead not found'); continue; }
    const phoneWorkable = callsPlanned && Boolean(leadCallNumber(lead));
    // With calls on and a CALL step in the plan, a lead with a dialable phone and no email is worked by phone.
    if ((!lead.email || !lead.email.trim()) && !phoneWorkable) { skip('Lead has no email address'); continue; }
    if (lead.doNotContact) { skip('Lead is marked do not contact'); continue; }
    if ((CLOSED_LEAD_STATUSES as readonly string[]).includes(String(lead.status))) {
      skip(`Lead status is ${String(lead.status)}`);
      continue;
    }
    const current = existingByLead.get(leadId);
    if (current && !REENROLLABLE.includes(current.status as AiRepStatus)) { skip('Already enrolled'); continue; }
    if (current && current.outcome === 'OPTED_OUT') { skip('Lead opted out of emails'); continue; }
    const eligible = current?.status === 'COMPLETED' && current.outcome === 'NO_RESPONSE' && current.reengageAllowed && !current.reengagedAt;
    if (reengage && (!eligible || !lead.email?.trim())) { skip('Lead cannot be re-engaged'); continue; }

    const owner = await resolveOwner(tenantId, lead, options);
    if (!owner) { skip('Lead has no owner'); continue; }

    const fields = {
      status: 'ACTIVE',
      ownerUserId: owner.userId,
      ownerEmployeeId: owner.employeeId,
      enrolledByUserId: options.userId,
      product: null,
      productReason: null,
      step: 0,
      planStep: 0,
      callAttempts: 0,
      nextActionType: 'EMAIL',
      nextActionAt: now,
      lastActionAt: null,
      lastInboundAt: null,
      pendingDraft: Prisma.DbNull,
      introVariant: null,
      introTestId: null,
      outcome: null,
      stopReason: null,
      failureCount: 0,
      leaseUntil: null,
      startedAt: now,
      endedAt: null,
      reengageAllowed: false,
      reengageCheckAt: null,
      closing: Prisma.DbNull,
      feedbackAskedAt: null,
      feedbackAt: null,
      ...(reengage ? { reengagedAt: now } : {}),
    };

    let enrollment: Enrollment | null = null;
    try {
      if (current) {
        const reset = await prisma.aiRepEnrollment.updateMany({
          where: reengage
            ? { id: current.id, tenantId, status: 'COMPLETED', outcome: 'NO_RESPONSE', reengageAllowed: true, reengagedAt: null }
            : { id: current.id, tenantId, status: { in: REENROLLABLE } },
          data: fields,
        });
        if (reset.count === 0) { skip('Already enrolled'); continue; }
        enrollment = await prisma.aiRepEnrollment.findFirst({ where: { id: current.id, tenantId } });
      } else {
        enrollment = await prisma.aiRepEnrollment.create({
          data: { ...fields, tenantId, leadId, pendingDraft: undefined },
        });
      }
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') { skip('Already enrolled'); continue; }
      throw error;
    }
    if (!enrollment) { skip('Already enrolled'); continue; }

    const summary = reengage
      ? `AI Sales Rep started working on ${leadNameOf(lead)} again after a quiet period (re-engagement)`
      : `AI Sales Rep started working on ${leadNameOf(lead)}`;
    await logEvent(enrollment, 'ENROLLED', summary, {
      metadata: { reenrolled: Boolean(current), enrolledByUserId: options.userId, ...(reengage ? { reengaged: true } : {}) },
    });
    // A person adding the lead again (not the AI's own re-engagement) decides about emails it could not read.
    if (current && options.userId && !options.system) await decideUnreadable(enrollment, options.userId);
    results.push({ leadId, enrolled: true, enrollmentId: enrollment.id });
  }
  return results;
}

interface PendingDraft {
  subject?: string;
  bodyText?: string;
  kind?: string;
  stopPromise?: boolean;
}

/** Send the pending draft (optionally edited) after the guard says go. */
async function approve(
  tenantId: string,
  id: string,
  edits: { subject?: string; body?: string } | undefined,
  actor: ServiceActor,
) {
  const enrollment = await loadEnrollment(tenantId, id, actor);
  const draft = (enrollment.pendingDraft || null) as PendingDraft | null;
  if (!draft || !['PENDING_APPROVAL', 'WAITING_HUMAN'].includes(enrollment.status)) {
    throw new BadRequestError('There is no draft waiting for approval');
  }
  const subject = (edits?.subject ?? draft.subject ?? '').trim();
  const bodyText = (edits?.body ?? draft.bodyText ?? '').trim();
  if (!subject || !bodyText) throw new BadRequestError('The email needs a subject and a body');

  const settings = await getSettings(tenantId);
  const lead = await prisma.lead.findFirst({
    where: { id: enrollment.leadId, tenantId },
    select: { id: true, firstName: true, lastName: true, companyName: true, email: true, timezone: true, doNotContact: true },
  });
  if (!lead) throw new NotFoundError('Lead not found');
  if (!lead.email) throw new BadRequestError('Lead has no email address');
  if (isReengagedRun(enrollment)) {
    const blocked = await reengageBlockedNow(enrollment, lead, new Date());
    if (blocked) throw new BadRequestError(`Cannot send: ${blocked}`);
  }

  // Claim the row so a double click or the worker cannot send the same draft twice.
  const now = new Date();
  const claim = await prisma.aiRepEnrollment.updateMany({
    where: {
      id: enrollment.id,
      tenantId,
      status: enrollment.status,
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: { leaseUntil: new Date(now.getTime() + LEASE_MS) },
  });
  if (claim.count === 0) throw new ConflictError('This lead is being processed. Try again in a moment.');

  try {
    const guardCfg = guardSettings(settings);
    if (guardCfg.addressMissing) throw new BadRequestError('Cannot send: fill in the business address in the AI Sales Rep settings first.');
    const guard = await check(guardCfg, enrollment, lead, now);
    if (!guard.ok) {
      if ('block' in guard) throw new BadRequestError(`Cannot send: ${guard.reason}`);
      throw new BadRequestError('Cannot send right now: the AI Sales Rep is paused, outside sending hours, or at its daily limit. Try again later.');
    }

    const gate = await stopGate({ tenantId, lead, enrollment, settings, now });
    if (!gate.ok) {
      if ('block' in gate) await stopEnrollment(enrollment, gate.reason, gate.outcome, now);
      throw new BadRequestError(`Cannot send${'block' in gate ? '' : ' right now'}: ${gate.reason}`);
    }

    await logEvent(enrollment, 'DRAFT_APPROVED', `Draft to ${leadNameOf(lead)} approved`, { channel: 'EMAIL', metadata: { approvedByUserId: actor.userId, edited: Boolean(edits) } });
    const sent = await sendAsOwner(enrollment, lead, { subject, bodyText });

    if (draft.kind === 'REPLY') {
      const timeZone = await resolveTimeZone(tenantId, lead);
      const earliest = addWorkingDays(now, HUMAN_ANSWER_PAUSE_WORKING_DAYS, guardSettings(settings), timeZone);
      const next = enrollment.nextActionAt && enrollment.nextActionAt.getTime() > earliest.getTime() ? enrollment.nextActionAt : earliest;
      await save(enrollment, {
        status: enrollment.outcome === 'INTERESTED' ? 'WAITING_HUMAN' : 'ACTIVE',
        pendingDraft: Prisma.DbNull,
        lastActionAt: now,
        nextActionAt: next,
        failureCount: 0,
      });
      await logEvent(enrollment, 'AUTO_REPLIED', `Reply to ${leadNameOf(lead)} sent: ${subject}`, { channel: 'EMAIL', emailId: sent.id });
    } else {
      const stepNumber = enrollment.step + 1;
      const plan = resolvePlan(settings);
      const position = planPosition(enrollment, plan.custom);
      const after = plan.custom ? nextPlanAction(plan.steps, position, now) : null;
      const totalEmails = plan.custom ? emailCount(plan.steps) : settings.emailSteps;
      // A step draft approved after a handover (the lead replied while it waited) sends
      // that one email only: the lead stays with a person, so no automatic follow-ups.
      const handedOver = enrollment.status === 'WAITING_HUMAN' || enrollment.outcome === 'INTERESTED';
      await save(enrollment, {
        status: handedOver ? 'WAITING_HUMAN' : 'ACTIVE',
        pendingDraft: Prisma.DbNull,
        step: stepNumber,
        lastActionAt: now,
        nextActionAt: after ? after.at : nextStepTime(settings as Parameters<typeof nextStepTime>[0], stepNumber, now),
        ...(after ? { planStep: position + 1, nextActionType: after.channel } : {}),
        failureCount: 0,
      });
      await logEvent(enrollment, 'EMAIL_SENT', `AI Sales Rep sent email ${stepNumber} of ${totalEmails} to ${leadNameOf(lead)}: ${subject}`, {
        channel: 'EMAIL',
        emailId: sent.id,
        // Phase 4 D2: the first email carries the intro version it was written with (stored on the enrollment with the draft).
        metadata: { step: stepNumber, subject, ...(typeof draft.stopPromise === 'boolean' ? { stopPromise: draft.stopPromise } : {}), ...(stepNumber === 1 ? introEventMetadata({ variant: enrollment.introVariant, testId: enrollment.introTestId }) : {}) },
      });
      await prisma.lead.updateMany({ where: { id: lead.id, tenantId, status: 'NEW' }, data: { status: 'CONTACTED' } });
    }
    return enrollment;
  } catch (error) {
    // Nothing was saved on a failed send: give the lease back so the user can retry.
    await prisma.aiRepEnrollment
      .updateMany({ where: { id: enrollment.id, tenantId, leaseUntil: { not: null } }, data: { leaseUntil: null } })
      .catch(() => undefined);
    throw error;
  }
}

async function pause(tenantId: string, id: string, actor: ServiceActor) {
  const enrollment = await loadEnrollment(tenantId, id, actor);
  if (!OPEN_STATUSES.includes(enrollment.status as AiRepStatus) || enrollment.status === 'PAUSED') {
    throw new BadRequestError('Only a lead being worked on can be paused');
  }
  const fromStatus = enrollment.status;
  await save(enrollment, {
    status: 'PAUSED',
    stopReason: fromStatus === 'WAITING_HUMAN' ? PAUSED_WAITING_HUMAN_REASON : PAUSED_REASON,
  });
  await logEvent(enrollment, 'PAUSED', 'AI Sales Rep paused for this lead', { metadata: { byUserId: actor.userId, fromStatus } });
  return enrollment;
}

/**
 * The lead may have been given to somebody else since it was added: emails go out from the owner's own mailbox, so a
 * resumed lead follows its current owner. A lead with no owner keeps the one it has, and so does a lead with a draft
 * waiting, because that text was written in the first owner's name.
 */
async function reassignedOwner(tenantId: string, enrollment: Enrollment, draft: PendingDraft | null) {
  if (draft) return null;
  const lead = await prisma.lead.findFirst({
    where: { id: enrollment.leadId, tenantId },
    select: { assignedTo: { select: { id: true, userId: true } } },
  });
  const owner = lead?.assignedTo;
  if (!owner?.userId || owner.userId === enrollment.ownerUserId) return null;
  return { ownerUserId: owner.userId, ownerEmployeeId: owner.id };
}

async function resume(tenantId: string, id: string, actor: ServiceActor) {
  const enrollment = await loadEnrollment(tenantId, id, actor);
  if (enrollment.status !== 'PAUSED') throw new BadRequestError('Only a paused lead can be resumed');
  const draft = (enrollment.pendingDraft || null) as PendingDraft | null;
  let status: AiRepStatus = 'ACTIVE';
  if (draft?.kind === 'REPLY' || enrollment.outcome === 'INTERESTED' || enrollment.stopReason === PAUSED_WAITING_HUMAN_REASON) {
    status = 'WAITING_HUMAN';
  }
  else if (draft) status = 'PENDING_APPROVAL';
  const newOwner = await reassignedOwner(tenantId, enrollment, draft);
  const now = new Date();
  const due = !enrollment.nextActionAt || enrollment.nextActionAt.getTime() < now.getTime();
  await save(enrollment, { status, stopReason: null, failureCount: 0, ...newOwner, ...(status === 'ACTIVE' && due ? { nextActionAt: now } : {}) });
  await logEvent(enrollment, 'RESUMED', `AI Sales Rep resumed for this lead${newOwner ? ' and now works for its new owner' : ''}`, {
    metadata: { byUserId: actor.userId, ...(newOwner ? { ownerChanged: true } : {}) },
  });
  if (actor.userId) await decideUnreadable(enrollment, actor.userId);
  await rearmMessageWakeups(tenantId, enrollment.id); // an unanswered WhatsApp or SMS question is answered now
  return enrollment;
}

/** What the lead wrote or said last and nobody answered yet: the AI reads it again and answers it. */
async function unansweredByUs(enrollment: Enrollment, lead: { id: string; email: string | null }) {
  const { tenantId, id, startedAt } = enrollment;
  const events = await prisma.aiRepEvent.findMany({
    where: { tenantId, enrollmentId: id, createdAt: { gte: startedAt }, type: { in: ['REPLY_RECEIVED', 'AUTO_REPLIED', 'EMAIL_SENT', 'MEETING_OFFERED', 'MEETING_BOOKED', 'HANDOVER', 'CALL_FINISHED', 'RESUMED'] } },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { type: true, emailId: true, metadata: true, createdAt: true },
  });
  const meta = (e: (typeof events)[number]) => (e.metadata ?? {}) as { matchedBy?: string; personNeeded?: string; status?: string; callStep?: boolean };
  const handover = events.find((e) => e.type === 'HANDOVER');
  // A complaint, a legal matter or a wish for a person was dealt with by the person who now lets the AI go on.
  const settled = Boolean(handover && meta(handover).personNeeded);
  // Handed over right after a phone talk: that call step of the plan is done, though the plan was not moved on.
  // (Older hand-overs do not say so themselves: there it is the one that came within a minute of the talk.)
  const resumed = events.find((e) => e.type === 'RESUMED')?.createdAt ?? startedAt;
  const talk = events.find((e) => e.type === 'CALL_FINISHED');
  const callDone = Boolean(
    talk && meta(talk).status === 'COMPLETED' && talk.createdAt > resumed &&
    events.some((e) => e.type === 'HANDOVER' && e.createdAt > resumed && (meta(e).callStep ?? Math.abs(e.createdAt.getTime() - talk.createdAt.getTime()) < 60_000)),
  );
  const spokeAt = talk && meta(talk).status === 'COMPLETED' ? talk.createdAt : null;
  const written = lead.email?.trim();
  // A planned email or text that crossed with their message is not an answer to it.
  const planned = events.filter((e) => e.type === 'EMAIL_SENT' && e.emailId).map((e) => e.emailId as string);
  const answeredAfter = async (at: Date) =>
    events.some((e) => ['AUTO_REPLIED', 'MEETING_OFFERED', 'MEETING_BOOKED'].includes(e.type) && e.createdAt > at) ||
    Boolean(
      await prisma.email.findFirst({
        where: { tenantId, status: 'SENT', createdAt: { gt: at }, id: { notIn: planned }, OR: [{ leadId: lead.id }, ...(written ? [{ toAddresses: { array_contains: [{ email: written }] } }] : [])] },
        select: { id: true },
      }),
    ) ||
    Boolean(await prisma.aiRepMessage.findFirst({ where: { tenantId, leadId: lead.id, direction: 'OUTBOUND', kind: { not: 'PLAN' }, status: { not: 'FAILED' }, createdAt: { gt: at } }, select: { id: true } }));

  const reply = events.find((e) => e.type === 'REPLY_RECEIVED' && e.emailId && meta(e).matchedBy !== 'THREAD');
  const email = reply ? await prisma.email.findFirst({ where: { tenantId, id: reply.emailId as string }, select: { receivedAt: true, createdAt: true } }) : null;
  const text = await prisma.aiRepMessage.findFirst({ where: { tenantId, leadId: lead.id, direction: 'INBOUND', createdAt: { gte: startedAt } }, orderBy: { createdAt: 'desc' }, select: { id: true, createdAt: true } });
  const call = written
    ? await prisma.aiRepCall.findFirst({
        where: { tenantId, enrollmentId: id, status: 'COMPLETED', resultHandledAt: { not: null }, startedAt: { gte: startedAt }, salesOutcome: { in: ['INTERESTED', 'MEETING_REQUESTED', 'UNCLEAR'] } },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      })
    : null;
  const found = [
    ...(email ? [{ kind: 'email' as const, at: email.receivedAt ?? email.createdAt, id: '' }] : []),
    ...(text ? [{ kind: 'text' as const, at: text.createdAt, id: text.id }] : []),
    ...(call ? [{ kind: 'call' as const, at: call.startedAt, id: '' }] : []),
  ].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (!found) return { settled, personNeeded: settled, lastWords: spokeAt, open: null, callDone };
  const answered = settled || (await answeredAfter(found.at));
  return { settled: answered, personNeeded: settled, lastWords: spokeAt && spokeAt > found.at ? spokeAt : found.at, open: answered ? null : found, callDone };
}

/** Full autopilot: a person gives a lead that waits for them back to the AI, which goes on from where the talk stopped. */
async function letContinue(tenantId: string, id: string, actor: ServiceActor) {
  const enrollment = await loadEnrollment(tenantId, id, actor);
  if (enrollment.status !== 'WAITING_HUMAN') throw new BadRequestError('This lead is not waiting for you');
  const settings = await getSettings(tenantId);
  if (!fullAutopilot(settings)) throw new BadRequestError('Turn on Full autopilot in the AI Sales Rep settings first');
  const lead = await prisma.lead.findFirst({ where: { id: enrollment.leadId, tenantId }, select: { id: true, email: true, timezone: true } });
  if (!lead) throw new NotFoundError('Lead not found');
  // They already agreed or paid: the AI makes the client instead of selling on.
  const { settled, open, callDone, personNeeded, lastWords } = await unansweredByUs(enrollment, lead);
  const closed = await finishClosing(enrollment, new Date(), { personNeeded, lastWords });
  if (closed === false) throw new ConflictError('The client could not be made automatically. Please convert the lead yourself');
  if (closed !== null) {
    await logEvent(enrollment, 'RESUMED', 'A person let the AI Sales Rep finish the sale', { metadata: { byUserId: actor.userId, from: 'closing' } });
    return prisma.aiRepEnrollment.findFirst({ where: { id, tenantId } });
  }
  const newOwner = await reassignedOwner(tenantId, enrollment, null);
  const now = new Date();
  // Somebody just dealt with this lead: the plan leaves them two working days, as after any answer.
  const earliest = settled ? addWorkingDays(now, HUMAN_ANSWER_PAUSE_WORKING_DAYS, guardSettings(settings), await resolveTimeZone(tenantId, lead)) : now;
  const step = callDone && enrollment.nextActionType === 'CALL' ? advance(enrollment, settings, now) : null;
  const plannedAt = step ? step.nextActionAt : enrollment.nextActionAt;
  const next = plannedAt && plannedAt.getTime() > earliest.getTime() && !open ? plannedAt : earliest;
  const taken = await prisma.aiRepEnrollment.updateMany({
    where: { id, tenantId, status: 'WAITING_HUMAN', OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    data: {
      status: 'ACTIVE', outcome: null, stopReason: null, failureCount: 0, pendingDraft: Prisma.DbNull, ...step, nextActionAt: next, ...newOwner,
      ...(open?.kind === 'email' ? { lastInboundAt: new Date(open.at.getTime() - 1) } : {}),
      ...(open?.kind === 'call' ? { nextActionType: AFTER_CALL } : {}),
    },
  });
  if (!taken.count) throw new ConflictError('This lead is being processed. Try again in a moment.');
  if (open?.kind === 'text') await prisma.aiRepMessage.updateMany({ where: { id: open.id, tenantId }, data: { handledAt: null } });
  await logEvent(enrollment, 'RESUMED', 'A person let the AI Sales Rep go on with this lead', { metadata: { byUserId: actor.userId, from: open?.kind ?? 'plan', ...(newOwner ? { ownerChanged: true } : {}) } });
  if (actor.userId) await decideUnreadable(enrollment, actor.userId);
  await rearmMessageWakeups(tenantId, id);
  return prisma.aiRepEnrollment.findFirstOrThrow({ where: { id, tenantId } });
}

async function endByUser(
  tenantId: string,
  id: string,
  actor: ServiceActor,
  kind: { event: 'STOPPED' | 'TAKEN_OVER'; reason: string; summary: string; outcome?: 'TAKEN_OVER' },
) {
  const enrollment = await loadEnrollment(tenantId, id, actor);
  if (REENROLLABLE.includes(enrollment.status as AiRepStatus)) throw new BadRequestError('This lead is already finished');
  await save(enrollment, {
    status: 'STOPPED',
    stopReason: kind.reason,
    endedAt: new Date(),
    nextActionAt: null,
    pendingDraft: Prisma.DbNull,
    ...(kind.outcome ? { outcome: kind.outcome } : {}),
  });
  await logEvent(enrollment, kind.event, kind.summary, { metadata: { byUserId: actor.userId } });
  return enrollment;
}

const stop = (tenantId: string, id: string, actor: ServiceActor) =>
  endByUser(tenantId, id, actor, { event: 'STOPPED', reason: STOPPED_BY_USER, summary: 'AI Sales Rep stopped by a user' });

const takeover = (tenantId: string, id: string, actor: ServiceActor) =>
  endByUser(tenantId, id, actor, {
    event: 'TAKEN_OVER',
    reason: 'A person took over this lead',
    summary: 'A person took over this lead from the AI Sales Rep',
    outcome: 'TAKEN_OVER',
  });

async function setPausedAll(tenantId: string, userId: string | null, paused: boolean) {
  await getSettings(tenantId);
  await prisma.aiRepSettings.update({ where: { tenantId }, data: { paused, updatedByUserId: userId } });
  return getSettings(tenantId);
}

const pauseAll = (tenantId: string, userId: string | null) => setPausedAll(tenantId, userId, true);
const resumeAll = async (tenantId: string, userId: string | null) => {
  const settings = await setPausedAll(tenantId, userId, false);
  await rearmMessageWakeups(tenantId); // the wake-ups given up while paused
  return settings;
};

async function overview(tenantId: string, actor: ServiceActor) {
  const ids = await visibleLeadIds(tenantId, actor);
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const weekAgo = new Date(now - 7 * DAY);
  const sentTypes = ['EMAIL_SENT', 'AUTO_REPLIED'];

  let grouped: Array<{ status: string; _count: { _all: number } }>;
  let sentToday: number;
  let sentWeek: number;
  let repliesWeek: number;
  let interested: number;
  let pendingApprovals: number;
  let latest: Array<{ id: string; enrollmentId: string; leadId: string; type: string; summary: string; createdAt: Date }>;

  if (!ids) {
    [grouped, sentToday, sentWeek, repliesWeek, interested, pendingApprovals, latest] = await Promise.all([
      prisma.aiRepEnrollment.groupBy({ by: ['status'], where: { tenantId }, _count: { _all: true } }),
      prisma.aiRepEvent.count({ where: { tenantId, type: { in: sentTypes }, createdAt: { gte: startOfToday } } }),
      prisma.aiRepEvent.count({ where: { tenantId, type: { in: sentTypes }, createdAt: { gte: weekAgo } } }),
      prisma.aiRepEvent.count({ where: { tenantId, type: 'REPLY_RECEIVED', createdAt: { gte: weekAgo } } }),
      prisma.aiRepEnrollment.count({ where: { tenantId, outcome: 'INTERESTED' } }),
      prisma.aiRepEnrollment.count({ where: { tenantId, status: 'PENDING_APPROVAL' } }),
      prisma.aiRepEvent.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: LATEST_EVENTS,
        select: { id: true, enrollmentId: true, leadId: true, type: true, summary: true, createdAt: true },
      }),
    ]);
  } else {
    // A rep who sees only some leads: the lead ids are ONE array value in each query (never an IN (...) list that can
    // pass the database's limit of bind values).
    const arr = Prisma.sql`ANY(${ids}::text[])`;
    const countEvents = async (types: string[], since: Date) =>
      Number((await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`SELECT COUNT(*) AS n FROM "AiRepEvent" WHERE "tenantId" = ${tenantId} AND "leadId" = ${arr} AND "type" = ANY(${types}::text[]) AND "createdAt" >= ${since}`))[0]?.n ?? 0);
    const countEnrollments = async (extra: Prisma.Sql) =>
      Number((await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`SELECT COUNT(*) AS n FROM "AiRepEnrollment" WHERE "tenantId" = ${tenantId} AND "leadId" = ${arr} ${extra}`))[0]?.n ?? 0);
    const [groupedRows, a, b, c, d, e, latestRows] = await Promise.all([
      prisma.$queryRaw<Array<{ status: string; n: bigint }>>(Prisma.sql`SELECT "status", COUNT(*) AS n FROM "AiRepEnrollment" WHERE "tenantId" = ${tenantId} AND "leadId" = ${arr} GROUP BY "status"`),
      countEvents(sentTypes, startOfToday),
      countEvents(sentTypes, weekAgo),
      countEvents(['REPLY_RECEIVED'], weekAgo),
      countEnrollments(Prisma.sql`AND "outcome" = 'INTERESTED'`),
      countEnrollments(Prisma.sql`AND "status" = 'PENDING_APPROVAL'`),
      prisma.$queryRaw<typeof latest>(Prisma.sql`SELECT "id", "enrollmentId", "leadId", "type", "summary", "createdAt" FROM "AiRepEvent" WHERE "tenantId" = ${tenantId} AND "leadId" = ${arr} ORDER BY "createdAt" DESC LIMIT ${LATEST_EVENTS}`),
    ]);
    grouped = groupedRows.map((r) => ({ status: r.status, _count: { _all: Number(r.n) } }));
    [sentToday, sentWeek, repliesWeek, interested, pendingApprovals, latest] = [a, b, c, d, e, latestRows];
  }

  const counts: Record<string, number> = {};
  for (const row of grouped) counts[row.status] = row._count._all;
  return {
    counts,
    emailsSentToday: sentToday,
    emailsSent7Days: sentWeek,
    replies7Days: repliesWeek,
    interested,
    pendingApprovals,
    latestEvents: latest,
  };
}

interface ListParams {
  status?: string;
  q?: string;
  leadIds?: string[];
  limit?: number;
  cursor?: string;
}

async function list(tenantId: string, params: ListParams, actor: ServiceActor) {
  const limit = Math.min(Math.max(Math.floor(params.limit || DEFAULT_LIST_LIMIT), 1), MAX_LIST_LIMIT);
  const q = stripControl(params.q || '').trim();
  const scoped = Boolean(actor.leadWhere && Object.keys(actor.leadWhere).length > 0);

  let rows: Awaited<ReturnType<typeof prisma.aiRepEnrollment.findMany>>;
  if (!q && !scoped) {
    const where: Prisma.AiRepEnrollmentWhereInput = { tenantId };
    if (params.status) where.status = params.status;
    // A leadIds filter that was given but is empty (for example "leadIds=,") matches no leads.
    if (params.leadIds) where.leadId = { in: params.leadIds };
    rows = await prisma.aiRepEnrollment.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
    });
  } else {
    // A search, or a rep who sees only some leads: one query among the leads that have an enrollment. The rep's
    // access is the lead condition itself (no id list goes into an IN (...) that could pass the bind limit; the
    // matching lead ids travel as one array value). The search runs inside the query, so no enrolled lead is
    // missed however many other leads match.
    const accessIds = scoped
      ? (await prisma.lead.findMany({ where: mergeWhereWithAccess<Prisma.LeadWhereInput>({ tenantId }, actor.leadWhere as Record<string, unknown>), select: { id: true } })).map((l) => l.id)
      : null;
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const found = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT e."id" AS "id"
      FROM "AiRepEnrollment" e
      ${q ? Prisma.sql`JOIN "Lead" l ON l."id" = e."leadId" AND l."tenantId" = e."tenantId"` : Prisma.empty}
      WHERE e."tenantId" = ${tenantId}
        ${params.status ? Prisma.sql`AND e."status" = ${params.status}` : Prisma.empty}
        ${accessIds ? Prisma.sql`AND e."leadId" = ANY(${accessIds}::text[])` : Prisma.empty}
        ${params.leadIds ? Prisma.sql`AND e."leadId" = ANY(${params.leadIds}::text[])` : Prisma.empty}
        ${q ? Prisma.sql`AND (l."firstName" ILIKE ${pattern} OR l."lastName" ILIKE ${pattern} OR l."companyName" ILIKE ${pattern} OR l."email" ILIKE ${pattern})` : Prisma.empty}
        ${params.cursor ? Prisma.sql`AND (e."updatedAt", e."id") < (SELECT c."updatedAt", c."id" FROM "AiRepEnrollment" c WHERE c."id" = ${params.cursor} AND c."tenantId" = ${tenantId})` : Prisma.empty}
      ORDER BY e."updatedAt" DESC, e."id" DESC
      LIMIT ${limit + 1}
    `);
    const order = new Map(found.map((f, i) => [f.id, i]));
    rows = found.length
      ? (await prisma.aiRepEnrollment.findMany({ where: { tenantId, id: { in: found.map((f) => f.id) } } })).sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0))
      : [];
  }
  const page = rows.slice(0, limit);
  const leads = await prisma.lead.findMany({
    where: { tenantId, id: { in: page.map((r) => r.leadId) } },
    select: { id: true, firstName: true, lastName: true, companyName: true, email: true },
  });
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const settings = await getSettings(tenantId);
  return {
    items: page.map((row) => {
      const lead = leadById.get(row.leadId);
      return {
        ...row,
        emailSteps: settings.emailSteps,
        reengaged: isReengagedRun(row),
        lead: lead
          ? { id: lead.id, name: leadNameOf(lead), companyName: lead.companyName, email: lead.email }
          : null,
      };
    }),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

/** The enrollment for one lead (or null) and its events. */
async function forLead(tenantId: string, leadId: string, actor: ServiceActor) {
  const lead = await prisma.lead.findFirst({ where: leadAccessWhere(tenantId, leadId, actor.leadWhere), select: { id: true } });
  if (!lead) throw new NotFoundError('Lead not found');
  const enrollment = await prisma.aiRepEnrollment.findFirst({ where: { tenantId, leadId } });
  if (!enrollment) return { enrollment: null, events: [] };
  const events = await prisma.aiRepEvent.findMany({
    where: { tenantId, enrollmentId: enrollment.id },
    orderBy: { createdAt: 'desc' },
    take: MAX_EVENTS_FOR_LEAD,
  });
  const { emailSteps } = await getSettings(tenantId);
  return { enrollment: { ...enrollment, emailSteps, reengaged: isReengagedRun(enrollment) }, events };
}

let initialized = false;

/** Auto-assign: enrol every new lead when the tenant switched on "auto assign new leads". */
function initializeAutomation(): void {
  if (initialized) return;
  initialized = true;
  eventBus.on(
    'lead.created',
    async (event) => {
      try {
        // Read, never create: a tenant that never used the feature must not get a row.
        const row = await prisma.aiRepSettings.findUnique({
          where: { tenantId: event.tenantId },
          select: { enabled: true, autoAssignNewLeads: true },
        });
        if (!row?.enabled || !row.autoAssignNewLeads) return;
        const [result] = await enroll(event.tenantId, [event.leadId], { userId: null, system: true });
        if (result && !result.enrolled) {
          logger.info('[AI Rep] auto-assign skipped a lead', { leadId: event.leadId, reason: result.reason });
        }
      } catch (error) {
        logger.warn('[AI Rep] auto-assign failed', { leadId: event.leadId, error: (error as Error).message });
      }
    },
    'ai-rep.auto-assign',
  );
}

export const aiRepService = {
  enroll,
  approve,
  pause,
  resume,
  letContinue,
  stop,
  takeover,
  overview,
  list,
  forLead,
  pauseAll,
  resumeAll,
  initializeAutomation,
};
