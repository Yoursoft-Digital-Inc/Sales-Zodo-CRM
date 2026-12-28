// AI Sales Rep settings and business knowledge: validation, storage, readiness.

import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, ConflictError } from '../../common/errors/HttpErrors';
import { planSchema } from './ai-rep.plan';
import { knowledgeSchema } from './ai-rep.settings-schema';
import { AI_REP_MODES, AiRepKnowledge, CONVERT_MODES } from './ai-rep.types';

export { knowledgeSchema };

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

const settingsFields = {
  enabled: z.boolean(),
  paused: z.boolean(),
  mode: z.enum(AI_REP_MODES),
  autoAssignNewLeads: z.boolean(),
  knowledge: knowledgeSchema,
  emailSteps: z.number().int().min(1).max(6),
  stepGapDays: z.array(z.number().int().min(0).max(60)).min(1).max(6),
  quietStart: hhmm,
  quietEnd: hhmm,
  sendDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  maxPerLeadPerDay: z.number().int().min(1).max(10),
  maxPerTenantPerDay: z.number().int().min(1).max(1000),
  allowPersonalEmails: z.boolean(),
};

/** Calling settings (Phase 2). All optional in the full schema so Phase 1 callers keep working. */
const callFields = {
  plan: planSchema.nullable(),
  callsEnabled: z.boolean(),
  callStart: hhmm,
  callEnd: hhmm,
  callDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  maxCallAttempts: z.number().int().min(1).max(10),
  maxCallsPerDay: z.number().int().min(1).max(1000),
  /** Phase 4 D1: retry a missed call at this business's best answering hour (once there are 50 answered calls). Off by default. */
  bestCallTimeEnabled: z.boolean(),
  voiceAgentId: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .transform((v) => (v ? v : null)),
};

/** Messaging settings (Phase 3: WhatsApp and SMS). Everything is off until an admin switches it on. */
const messageFields = {
  smsEnabled: z.boolean(),
  whatsappEnabled: z.boolean(),
  smsIndiaDltConfirmed: z.boolean(),
  requireMessagingConsent: z.boolean(),
  messageStart: hhmm,
  messageEnd: hhmm,
  maxMessagesPerLeadPerDay: z.number().int().min(1).max(10),
  maxMessagesPerDay: z.number().int().min(1).max(5000),
  /** Phase 4: offer meeting times to interested leads (needs at least one switched-on availability). */
  bookingEnabled: z.boolean(),
};

/** Reply settings (Phase 4 D3). Optional in the full schema so earlier callers keep working. */
const replyFields = {
  /** Also link a reply that answers an AI email by its In-Reply-To / References headers, from any address. Off by default. */
  threadMatchEnabled: z.boolean(),
};

/** Re-engagement (Phase 4 D5) and questions the AI could not answer (D4). Both off by default. */
const followUpFields = {
  reengageEnabled: z.boolean(),
  reengageAfterDays: z.number().int().min(30).max(365),
  knowledgeGapsEnabled: z.boolean(),
};

/**
 * The calling server refuses fields it does not know, so the switch cannot be turned on before that server can say it.
 * When it can: set this to true and add the switch to LeadToClientSettings.tsx.
 */
const RECORDING_NOTICE_READY = false;

/** From lead to client: research, the step after a call, feedback, and making the client. All off by default. */
const closeFields = {
  researchEnabled: z.boolean(),
  continueAfterCallEnabled: z.boolean(),
  feedbackEnabled: z.boolean(),
  convertMode: z.enum(CONVERT_MODES),
  /** Phone only leads whose consent to AI calls is recorded, or who asked for the call. */
  requireCallConsent: z.boolean(),
  /** The business address under every AI email. */
  senderAddress: z.string().trim().max(200).nullable().transform((v) => v || null),
  /** Hold every AI email while there is no business address. */
  requireSenderAddress: z.boolean(),
  /** The AI goes on by itself; see ai-rep.autopilot.ts. */
  fullAutopilot: z.boolean(),
  /** The AI says at the start of each call that it may be recorded. */
  announceRecording: z.boolean().refine((on) => !on || RECORDING_NOTICE_READY, 'is not available yet: the calling server cannot say it'),
};

type CrossFields = { emailSteps: number; stepGapDays: number[]; quietStart: string; quietEnd: string; sendDays: number[] };
type CrossIssue = { field: string; message: string };

/** Cross-field rules, applied to the complete (merged) settings. */
function crossIssues(s: CrossFields): CrossIssue[] {
  const issues: CrossIssue[] = [];
  if (s.stepGapDays.length !== s.emailSteps) issues.push({ field: 'stepGapDays', message: 'must have one value per email' });
  if (s.stepGapDays[0] !== 0) issues.push({ field: 'stepGapDays', message: 'first value must be 0' });
  for (let i = 1; i < s.stepGapDays.length; i++) {
    if (s.stepGapDays[i] <= s.stepGapDays[i - 1]) {
      issues.push({ field: 'stepGapDays', message: 'must be ascending' });
      break;
    }
  }
  if (s.quietStart >= s.quietEnd) issues.push({ field: 'quietStart', message: 'must be earlier than quietEnd' });
  if (new Set(s.sendDays).size !== s.sendDays.length) issues.push({ field: 'sendDays', message: 'must not repeat a day' });
  return issues;
}

/** Cross-field rules for the calling hours. */
function callIssues(s: { callStart: string; callEnd: string; callDays: number[] }): CrossIssue[] {
  const issues: CrossIssue[] = [];
  if (s.callStart >= s.callEnd) issues.push({ field: 'callStart', message: 'must be earlier than callEnd' });
  if (new Set(s.callDays).size !== s.callDays.length) issues.push({ field: 'callDays', message: 'must not repeat a day' });
  return issues;
}

/** Cross-field rules for the messaging hours. */
function messageIssues(s: { messageStart: string; messageEnd: string }): CrossIssue[] {
  return s.messageStart >= s.messageEnd ? [{ field: 'messageStart', message: 'must be earlier than messageEnd' }] : [];
}

/**
 * Fields that are checked against each other. A save that changes one of them
 * also writes the others in its group, so the stored pair always passed the
 * cross-field rules together, even when two saves run at the same time.
 */
const FIELD_GROUPS: Record<string, readonly string[]> = {
  emailSteps: ['emailSteps', 'stepGapDays'],
  stepGapDays: ['emailSteps', 'stepGapDays'],
  quietStart: ['quietStart', 'quietEnd'],
  quietEnd: ['quietStart', 'quietEnd'],
  callStart: ['callStart', 'callEnd'],
  callEnd: ['callStart', 'callEnd'],
  messageStart: ['messageStart', 'messageEnd'],
  messageEnd: ['messageStart', 'messageEnd'],
};

export const settingsSchema = z
  .object({ ...settingsFields, ...z.object(callFields).partial().shape, ...z.object(messageFields).partial().shape, ...z.object(replyFields).partial().shape, ...z.object(followUpFields).partial().shape, ...z.object(closeFields).partial().shape })
  .strict()
  .superRefine((s, ctx) => {
    for (const issue of crossIssues(s)) ctx.addIssue({ code: 'custom', path: [issue.field], message: issue.message });
    if (s.callStart !== undefined && s.callEnd !== undefined && s.callDays !== undefined) {
      for (const issue of callIssues({ callStart: s.callStart, callEnd: s.callEnd, callDays: s.callDays })) {
        ctx.addIssue({ code: 'custom', path: [issue.field], message: issue.message });
      }
    }
    if (s.messageStart !== undefined && s.messageEnd !== undefined) {
      for (const issue of messageIssues({ messageStart: s.messageStart, messageEnd: s.messageEnd })) {
        ctx.addIssue({ code: 'custom', path: [issue.field], message: issue.message });
      }
    }
  });
export const settingsUpdateSchema = z
  .object({
    ...settingsFields,
    ...callFields,
    ...messageFields,
    ...replyFields,
    ...followUpFields,
    ...closeFields,
    /** Not a setting: the FAQ questions the knowledge form was opened with. FAQs added since then are kept. */
    knowledgeFaqsSeen: z.array(z.string().max(300)).max(40),
  })
  .partial()
  .strict();

export type AiRepSettingsValues = z.infer<typeof settingsSchema>;
export type AiRepSettingsUpdate = z.infer<typeof settingsUpdateSchema>;

const issueText = (error: z.ZodError) => error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');

export const DEFAULT_SETTINGS = {
  enabled: false,
  paused: false,
  mode: 'APPROVE_FIRST',
  autoAssignNewLeads: false,
  knowledge: {},
  emailSteps: 4,
  stepGapDays: [0, 3, 7, 12],
  quietStart: '09:00',
  quietEnd: '18:00',
  sendDays: [1, 2, 3, 4, 5],
  maxPerLeadPerDay: 1,
  maxPerTenantPerDay: 100,
  allowPersonalEmails: false,
} as const;

/** What is still missing before the AI Sales Rep can be switched on. */
export function knowledgeMissing(knowledge: unknown): string[] {
  const k = (knowledge && typeof knowledge === 'object' ? knowledge : {}) as Partial<AiRepKnowledge>;
  const missing: string[] = [];
  if (!k.pitch || !String(k.pitch).trim()) missing.push('pitch');
  if (!k.callToAction || !String(k.callToAction).trim()) missing.push('call to action');
  const products = Array.isArray(k.products) ? k.products.filter((p) => p && String(p.name || '').trim()) : [];
  if (products.length === 0) missing.push('at least one product');
  return missing;
}

export function knowledgeReady(knowledge: unknown): boolean {
  return knowledgeMissing(knowledge).length === 0;
}

function normaliseKnowledge(raw: unknown): AiRepKnowledge {
  const parsed = knowledgeSchema.safeParse(raw ?? {});
  // Stored data was validated on save; if it was edited by hand and no longer
  // parses, treat it as empty rather than failing every request.
  return (parsed.success ? parsed.data : knowledgeSchema.parse({})) as AiRepKnowledge;
}

/** A stored JSON number list, or an empty list when it is not one. */
function numberList(raw: unknown): number[] {
  return Array.isArray(raw) && raw.every((v) => typeof v === 'number') ? (raw as number[]) : [];
}

function present<T extends { knowledge: unknown }>(row: T) {
  const knowledge = normaliseKnowledge(row.knowledge);
  return { ...row, knowledge };
}

/** The stored row as it is, creating the default (switched off) row if missing. */
async function getStoredSettings(tenantId: string) {
  const existing = await prisma.aiRepSettings.findUnique({ where: { tenantId } });
  if (existing) return existing;
  try {
    return await prisma.aiRepSettings.create({ data: { tenantId } });
  } catch (error: any) {
    if (error?.code === 'P2002') {
      const row = await prisma.aiRepSettings.findUnique({ where: { tenantId } });
      if (row) return row;
    }
    throw error;
  }
}

/** Returns the tenant's settings, creating the default (switched off) row if missing. */
export async function getSettings(tenantId: string) {
  return present(await getStoredSettings(tenantId));
}

/** How many times a save is re-read and re-checked when another save changed the row under it. */
const SAVE_ATTEMPTS = 3;

/** Thrown inside a save when its conditional write found the row changed since it was read. */
class SaveConflict extends Error {}

/** A JSON filter value for an exact match on a stored JSON column. */
const jsonValue = (raw: unknown) => (raw === null ? Prisma.JsonNull : (raw as Prisma.InputJsonValue));

export async function updateSettings(tenantId: string, userId: string | null, input: unknown) {
  const parsedInput = settingsUpdateSchema.safeParse(input);
  if (!parsedInput.success) throw new BadRequestError(issueText(parsedInput.error));
  const patch = parsedInput.data;

  for (let attempt = 1; ; attempt++) {
    try {
      return await saveOnce(tenantId, userId, patch);
    } catch (error) {
      if (!(error instanceof SaveConflict)) throw error;
      if (attempt >= SAVE_ATTEMPTS) {
        throw new ConflictError('The AI Sales Rep settings were changed by someone else at the same time. Reload and try again.');
      }
    }
  }
}

/** The knowledge being saved, plus the stored FAQs that were added after the form was opened. */
function keepNewFaqs(next: AiRepKnowledge, stored: AiRepKnowledge, seen: string[]): AiRepKnowledge {
  const known = new Set([...seen, ...(next.faqs ?? []).map((f) => f.question)].map((q) => q.trim().toLowerCase()));
  const added = (stored.faqs ?? []).filter((f) => !known.has(f.question.trim().toLowerCase()));
  if (!added.length) return next;
  const faqs = [...(next.faqs ?? []), ...added];
  if (faqs.length > 40) throw new BadRequestError('An FAQ was added while you were editing and the list is full (40). Reload and try again.');
  return { ...next, faqs };
}

async function saveOnce(tenantId: string, userId: string | null, input: AiRepSettingsUpdate) {
  const stored = await getStoredSettings(tenantId);
  const current = present(stored);
  const { knowledgeFaqsSeen: seen, ...patch } = input;
  const merging = Boolean(seen && patch.knowledge);
  if (merging) patch.knowledge = keepNewFaqs(patch.knowledge as AiRepKnowledge, current.knowledge, seen!) as typeof patch.knowledge;
  if (patch.fullAutopilot === true) {
    // Full autopilot means nothing waits for a person, so the settings that make the AI wait are switched with it.
    const open = await prisma.aiRepAvailability.count({ where: { tenantId, enabled: true } });
    Object.assign(patch, { mode: 'AUTOPILOT', continueAfterCallEnabled: true, convertMode: 'AUTO', ...(open ? { bookingEnabled: true } : {}) });
  } else if (current.fullAutopilot && (patch.mode === 'APPROVE_FIRST' || patch.continueAfterCallEnabled === false || (patch.convertMode && patch.convertMode !== 'AUTO'))) {
    patch.fullAutopilot = false;
  }
  // `merged` is only used to check the result of this save. The write below
  // contains just the fields this request changed, so a save that runs at the
  // same time (for example "Pause everything") is never overwritten with the
  // value this request happened to read.
  const merged = {
    enabled: current.enabled,
    paused: current.paused,
    mode: current.mode,
    autoAssignNewLeads: current.autoAssignNewLeads,
    knowledge: current.knowledge,
    emailSteps: current.emailSteps,
    stepGapDays: numberList(current.stepGapDays),
    quietStart: current.quietStart,
    quietEnd: current.quietEnd,
    sendDays: numberList(current.sendDays),
    maxPerLeadPerDay: current.maxPerLeadPerDay,
    maxPerTenantPerDay: current.maxPerTenantPerDay,
    allowPersonalEmails: current.allowPersonalEmails,
    plan: (stored.plan ?? null) as unknown,
    callsEnabled: current.callsEnabled,
    callStart: current.callStart,
    callEnd: current.callEnd,
    callDays: numberList(current.callDays),
    maxCallAttempts: current.maxCallAttempts,
    maxCallsPerDay: current.maxCallsPerDay,
    bestCallTimeEnabled: current.bestCallTimeEnabled,
    voiceAgentId: current.voiceAgentId ?? null,
    smsEnabled: current.smsEnabled,
    whatsappEnabled: current.whatsappEnabled,
    smsIndiaDltConfirmed: current.smsIndiaDltConfirmed,
    requireMessagingConsent: current.requireMessagingConsent,
    messageStart: current.messageStart,
    messageEnd: current.messageEnd,
    maxMessagesPerLeadPerDay: current.maxMessagesPerLeadPerDay,
    maxMessagesPerDay: current.maxMessagesPerDay,
    bookingEnabled: current.bookingEnabled,
    threadMatchEnabled: current.threadMatchEnabled,
    reengageEnabled: current.reengageEnabled,
    reengageAfterDays: current.reengageAfterDays,
    knowledgeGapsEnabled: current.knowledgeGapsEnabled,
    researchEnabled: current.researchEnabled,
    continueAfterCallEnabled: current.continueAfterCallEnabled,
    feedbackEnabled: current.feedbackEnabled,
    convertMode: current.convertMode,
    requireCallConsent: current.requireCallConsent,
    senderAddress: current.senderAddress,
    requireSenderAddress: current.requireSenderAddress,
    announceRecording: current.announceRecording,
    fullAutopilot: current.fullAutopilot,
    ...patch,
  };

  // Fields this save writes: the patched ones plus their cross-field partners.
  const written = new Set<string>();
  for (const key of Object.keys(patch)) {
    for (const field of FIELD_GROUPS[key] ?? [key]) written.add(field);
  }

  // Cross-field rules are checked on the merged result, but only for fields
  // this save writes: a problem in a stored value that is not being changed
  // must never block an unrelated save such as "Pause everything".
  const issues = [...crossIssues(merged), ...callIssues(merged), ...messageIssues(merged)].filter((i) => written.has(i.field));
  if (issues.length) throw new BadRequestError(issues.map((i) => `${i.field}: ${i.message}`).join('; '));

  // The ready rule applies when this save switches the feature on, or changes
  // the knowledge of a feature that is (or will be) on. Pausing, switching off
  // and other settings saves are never blocked by it.
  const enabling = patch.enabled === true;
  const changingKnowledge = patch.knowledge !== undefined;
  if (enabling || (changingKnowledge && merged.enabled)) {
    const missing = knowledgeMissing(merged.knowledge);
    if (missing.length) {
      throw new BadRequestError(`Fill in the business knowledge before switching AI Sales Rep on. Still missing: ${missing.join(', ')}.`);
    }
  }

  // Calls can only be switched on with a saved platform connection and a voice agent.
  if (patch.callsEnabled === true) {
    const connection = await prisma.aiRepVoiceConnection.findUnique({ where: { tenantId }, select: { enabled: true } });
    if (!connection?.enabled) throw new BadRequestError('Connect the AI calling service before switching calls on.');
    if (!merged.voiceAgentId) throw new BadRequestError('Choose the voice agent that makes the calls before switching calls on.');
  }

  // Booking can only be switched on once someone has saved a switched-on availability (otherwise there is nothing to offer).
  if (patch.bookingEnabled === true) {
    const open = await prisma.aiRepAvailability.count({ where: { tenantId, enabled: true } });
    if (open === 0) throw new BadRequestError('Switch on and save your availability (working hours) before switching meeting booking on.');
  }

  // WhatsApp and SMS can only be switched on with a saved connection that has a sender for that channel.
  if (patch.smsEnabled === true || patch.whatsappEnabled === true) {
    const connection = await prisma.aiRepMessagingConnection.findUnique({ where: { tenantId }, select: { smsFrom: true, whatsappFrom: true, messagingServiceSid: true } });
    if (!connection) throw new BadRequestError('Connect the messaging account before switching WhatsApp or SMS on.');
    if (patch.smsEnabled === true && !connection.smsFrom && !connection.messagingServiceSid) throw new BadRequestError('Add an SMS sender number to the messaging connection before switching SMS on.');
    if (patch.whatsappEnabled === true && !connection.whatsappFrom) throw new BadRequestError('Add a WhatsApp sender number to the messaging connection before switching WhatsApp on.');
  }

  const data: Record<string, unknown> = { updatedByUserId: userId };
  for (const field of written) data[field] = merged[field as keyof typeof merged];
  if (written.has('sendDays')) data.sendDays = [...merged.sendDays].sort((a, b) => a - b);
  if (written.has('callDays')) data.callDays = [...merged.callDays].sort((a, b) => a - b);
  if (written.has('plan')) data.plan = merged.plan === null ? Prisma.JsonNull : (merged.plan as Prisma.InputJsonValue);
  // Stored knowledge is written only when this save sends new knowledge, so
  // stored knowledge that no longer parses is never silently replaced.

  // "On" and "knowledge" are checked against each other but saved by
  // different requests, so a save whose check relied on the other one having
  // the value it read writes only if that value is still stored, and also
  // writes that value back, so the pair it stores is the pair it checked:
  // - switching on (knowledge not in this save) relied on the stored knowledge;
  // - saving knowledge that is not ready while off relied on staying off.
  // If another save changed the value in between, the save is read and
  // checked again (see updateSettings).
  const where: Prisma.AiRepSettingsWhereUniqueInput = { tenantId };
  // Merged with what is stored: written only if that is still what is stored.
  if (merging) where.knowledge = { equals: jsonValue(stored.knowledge) };
  if (enabling && !changingKnowledge) {
    where.knowledge = { equals: jsonValue(stored.knowledge) };
    data.knowledge = jsonValue(stored.knowledge);
  } else if (changingKnowledge && patch.enabled === undefined && !merged.enabled && !knowledgeReady(merged.knowledge)) {
    where.enabled = false;
    data.enabled = false;
  }

  try {
    const saved = await prisma.aiRepSettings.update({ where, data });
    return present(saved);
  } catch (error: any) {
    if (error?.code === 'P2025' && Object.keys(where).length > 1) throw new SaveConflict();
    throw error;
  }
}

/** Products suggested from the tenant's active service catalogue (max 20). */
export async function suggestedProducts(tenantId: string) {
  const services = await prisma.service.findMany({
    where: { tenantId, isActive: true },
    orderBy: { name: 'asc' },
    take: 20,
    select: { name: true, description: true, basePrice: true },
  });
  return services
    .filter((s) => s.name && s.name.trim())
    .map((s) => ({
      name: s.name.trim().slice(0, 80),
      description: (s.description || '').trim().slice(0, 500),
      ...(s.basePrice != null ? { price: `from $${Number(s.basePrice).toLocaleString('en-US')}`.slice(0, 120) } : {}),
    }));
}
