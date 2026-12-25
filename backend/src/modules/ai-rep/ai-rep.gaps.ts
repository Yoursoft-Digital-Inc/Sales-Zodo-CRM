// Phase 4 D4: the questions the AI could not answer. A question is kept when the model says the business knowledge has no
// answer for it AND that reply goes to a person; each time is the HANDOVER event carrying its id, so every count comes
// from the events of this business. Questions are plain text written by a model from a stranger's words: they are cleaned
// before they are stored and are never put into a prompt. Only an answer the owner writes becomes knowledge.

import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../common/utils/logger';
import { BadRequestError, NotFoundError } from '../../common/errors/HttpErrors';
import { knowledgeSchema } from './ai-rep.settings-schema';
import { stripControl } from './ai-rep.text';
import { AiRepGapList, AiRepGapStatus, AiRepKnowledge, AiRepKnowledgeGapView, GapsReport } from './ai-rep.types';

const MAX_QUESTION = 300;
const MAX_FAQS = 40;
const MAX_LIST = 100;
const MAX_LINKED_LEADS = 5;
const MAX_TOP = 5;
const SIMILAR_AMONG = 200;
const SIMILAR_SHARE = 0.75;

// ---------------------------------------------------------------- cleaning and grouping

/** A person or a negotiation, not a missing fact: never a gap, whatever the model says. */
const FOR_A_PERSON =
  /\b(discounts?|contracts?|complain\w*|complaints?|lawyers?|attorneys?|legal|lawsuits?|sue)\b|\b(speak|talk|chat)\s+(to|with)\s+(a\s+|an\s+|your\s+)?(real\s+)?(person|human|someone|somebody|manager|representative|rep)\b|\breal person\b/i;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The question as it may be stored, or null when it is not a gap: plain text without tags, links, addresses, numbers that
 * look like a phone, or the lead's own name; nothing when it (or the reply) touches a never-say topic.
 */
export function gapCandidate(
  raw: string | null | undefined,
  context: { knowledge: AiRepKnowledge; reply: string; lead: { firstName?: string | null; lastName?: string | null; companyName?: string | null } },
): string | null {
  if (!raw) return null;
  const never = (context.knowledge.neverSay || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  const heard = `${raw}\n${context.reply}`.toLowerCase();
  if (never.some((topic) => heard.includes(topic))) return null;
  let text = stripControl(raw)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/[^\s,;()]+@[^\s,;()]+/g, ' ')
    .replace(/\+?\d(?:[\s().-]*\d){6,}/g, ' ');
  const { firstName, lastName, companyName } = context.lead;
  for (const name of [companyName, firstName, lastName]) {
    const n = (name || '').trim();
    if (n.length > 1) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(n)}(?![\\p{L}\\p{N}])(['\u2019]s)?`, 'giu'), ' ');
  }
  text = text.replace(/\s+/g, ' ').replace(/ ([?.!,])/g, '$1').trim().slice(0, MAX_QUESTION).trim();
  if (!/\p{L}{2}/u.test(text) || FOR_A_PERSON.test(text)) return null;
  return text;
}

const FILLER = new Set(
  ('a an the is are am was were be been do does did doing can could will would shall should may might you your yours we our us i my me it its ' +
    'this that these those there any some of for to in on at by with and or so please kindly what whats which how about have has had get gets tell know much')
    .split(' '),
);
const PRICE_WORDS = new Set(['price', 'prices', 'priced', 'pricing', 'cost', 'costs', 'costing', 'fee', 'fees', 'rate', 'rates', 'charge', 'charges']);

/** The question reduced to its words: the same question in other words order or with other filler gives the same key. */
export function gapKey(question: string): string {
  const plain = question
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\bhow much\b/g, 'price');
  const words = plain.split(' ').filter((w) => w && !FILLER.has(w)).map((w) => (PRICE_WORDS.has(w) ? 'price' : w));
  return words.length ? [...new Set(words)].sort().join(' ') : plain;
}

/** Shared words over the longer list, or 0 when fewer than two words are shared. */
function similarity(a: string, b: string): number {
  const x = a.split(' ');
  const y = new Set(b.split(' '));
  const shared = x.filter((w) => y.has(w)).length;
  return shared >= 2 ? shared / Math.max(x.length, y.size) : 0;
}

/** Keeps one asked question and returns its id (null when it could not be kept: the hand-over goes on). */
export async function recordGap(tenantId: string, question: string, now: Date = new Date()): Promise<string | null> {
  try {
    const key = gapKey(question);
    if (!key) return null;
    let found = await prisma.aiRepKnowledgeGap.findUnique({ where: { tenantId_key: { tenantId, key } }, select: { id: true } });
    if (!found) {
      const recent = await prisma.aiRepKnowledgeGap.findMany({ where: { tenantId }, orderBy: { lastAskedAt: 'desc' }, take: SIMILAR_AMONG, select: { id: true, key: true } });
      let best = SIMILAR_SHARE;
      for (const row of recent) {
        const share = similarity(key, row.key);
        if (share >= best) {
          best = share;
          found = row;
        }
      }
    }
    if (!found) {
      try {
        const created = await prisma.aiRepKnowledgeGap.create({ data: { tenantId, key, question, firstAskedAt: now, lastAskedAt: now }, select: { id: true } });
        return created.id;
      } catch (error) {
        if ((error as { code?: string })?.code !== 'P2002') throw error;
        found = await prisma.aiRepKnowledgeGap.findUnique({ where: { tenantId_key: { tenantId, key } }, select: { id: true } });
        if (!found) return null;
      }
    }
    await prisma.aiRepKnowledgeGap.updateMany({ where: { id: found.id, tenantId }, data: { lastAskedAt: now } });
    // Asked again after it was answered: open again. A dismissed one stays hidden (it still counts in the report).
    await prisma.aiRepKnowledgeGap.updateMany({ where: { id: found.id, tenantId, status: 'ANSWERED' }, data: { status: 'OPEN', askedAgain: true, closedAt: null, closedByUserId: null } });
    return found.id;
  } catch (error) {
    logger.warn('[AI Rep] could not keep an unanswered question', { tenantId, error: (error as Error).message });
    return null;
  }
}

// ---------------------------------------------------------------- reading

type GapRow = Prisma.AiRepKnowledgeGapGetPayload<Record<string, never>>;

const gapEvents = (tenantId: string) =>
  Prisma.sql`"AiRepEvent" x WHERE x."tenantId" = ${tenantId} AND x.type = 'HANDOVER' AND x.metadata->>'gapId' IS NOT NULL`;

const leadLabel = (l: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  [l.firstName, l.lastName].filter(Boolean).join(' ').trim() || l.companyName || 'Lead';

/** The rows with their counts and their newest leads. */
async function withCounts(tenantId: string, rows: GapRow[]): Promise<AiRepKnowledgeGapView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const asked = await prisma.$queryRaw<Array<{ gap: string; lead: string; times: bigint; last: Date }>>(Prisma.sql`
    SELECT x.metadata->>'gapId' AS gap, x."leadId" AS lead, count(*) AS times, max(x."createdAt") AS last
    FROM ${gapEvents(tenantId)} AND x.metadata->>'gapId' = ANY(${ids}::text[])
    GROUP BY 1, 2 ORDER BY last DESC`);
  const newest = new Map<string, string[]>();
  for (const a of asked) {
    const list = newest.get(a.gap) ?? [];
    if (list.length < MAX_LINKED_LEADS) newest.set(a.gap, [...list, a.lead]);
  }
  const leads = await prisma.lead.findMany({
    where: { tenantId, id: { in: [...new Set([...newest.values()].flat())] } },
    select: { id: true, firstName: true, lastName: true, companyName: true },
  });
  const byId = new Map(leads.map((l) => [l.id, l]));
  return rows.map((row) => {
    const mine = asked.filter((a) => a.gap === row.id);
    return {
      id: row.id,
      question: row.question,
      status: row.status as AiRepGapStatus,
      timesAsked: mine.reduce((sum, a) => sum + Number(a.times), 0),
      leadCount: mine.length,
      firstAskedAt: row.firstAskedAt.toISOString(),
      lastAskedAt: row.lastAskedAt.toISOString(),
      askedAgain: row.askedAgain,
      closedAt: row.closedAt?.toISOString() ?? null,
      leads: (newest.get(row.id) ?? []).flatMap((id) => {
        const lead = byId.get(id);
        return lead ? [{ id, name: leadLabel(lead) }] : [];
      }),
    };
  });
}

const switchedOn = async (tenantId: string): Promise<boolean> =>
  Boolean((await prisma.aiRepSettings.findUnique({ where: { tenantId }, select: { knowledgeGapsEnabled: true } }))?.knowledgeGapsEnabled);

export async function listGaps(tenantId: string, status: AiRepGapStatus): Promise<AiRepGapList> {
  const [enabled, total, found] = await Promise.all([
    switchedOn(tenantId),
    prisma.aiRepKnowledgeGap.count({ where: { tenantId, status } }),
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT g.id FROM "AiRepKnowledgeGap" g
      LEFT JOIN (SELECT x.metadata->>'gapId' AS gap, count(*) AS times FROM ${gapEvents(tenantId)} GROUP BY 1) c ON c.gap = g.id
      WHERE g."tenantId" = ${tenantId} AND g.status = ${status}
      ORDER BY COALESCE(c.times, 0) DESC, g."lastAskedAt" DESC, g.id
      LIMIT ${MAX_LIST}`),
  ]);
  const order = new Map(found.map((f, i) => [f.id, i]));
  const rows = await prisma.aiRepKnowledgeGap.findMany({ where: { tenantId, id: { in: found.map((f) => f.id) } } });
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return { enabled, items: await withCounts(tenantId, rows), total };
}

// ---------------------------------------------------------------- the owner's actions

async function view(tenantId: string, id: string): Promise<AiRepKnowledgeGapView> {
  const row = await prisma.aiRepKnowledgeGap.findFirst({ where: { id, tenantId } });
  if (!row) throw new NotFoundError('Question not found');
  return (await withCounts(tenantId, [row]))[0];
}

/**
 * Adds the owner's answer to the business knowledge as an FAQ and closes the question, together. The settings row is
 * locked while the knowledge is read and written, so two answers at once both stay.
 */
export async function answerGap(tenantId: string, userId: string, id: string, input: { question: string; answer: string }): Promise<AiRepKnowledgeGapView> {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ knowledge: unknown }>>(Prisma.sql`SELECT "knowledge" FROM "AiRepSettings" WHERE "tenantId" = ${tenantId} FOR UPDATE`);
    const gap = await tx.aiRepKnowledgeGap.findFirst({ where: { id, tenantId }, select: { status: true } });
    if (!gap || !locked.length) throw new NotFoundError('Question not found');
    if (gap.status !== 'OPEN') throw new BadRequestError('Only an open question can be answered.');
    const parsed = knowledgeSchema.safeParse(locked[0].knowledge ?? {});
    if (!parsed.success) throw new BadRequestError('Save the business knowledge on the Knowledge tab first: what is stored cannot be read.');
    const knowledge = parsed.data as AiRepKnowledge;
    const faqs = [...(knowledge.faqs ?? [])];
    const faq = { question: input.question, answer: input.answer };
    const same = faqs.findIndex((f) => f.question.trim().toLowerCase() === input.question.trim().toLowerCase());
    if (same >= 0) faqs[same] = faq; // answered before: the new answer replaces the old one
    else if (faqs.length >= MAX_FAQS) throw new BadRequestError(`The FAQ list is full (${MAX_FAQS}). Remove one on the Knowledge tab, then answer this question.`);
    else faqs.push(faq);
    await tx.aiRepSettings.update({ where: { tenantId }, data: { knowledge: { ...knowledge, faqs } as unknown as Prisma.InputJsonValue, updatedByUserId: userId } });
    const now = new Date();
    const closed = await tx.aiRepKnowledgeGap.updateMany({ where: { id, tenantId, status: 'OPEN' }, data: { status: 'ANSWERED', askedAgain: false, answeredAt: now, closedAt: now, closedByUserId: userId } });
    if (!closed.count) throw new BadRequestError('Only an open question can be answered.');
  });
  return view(tenantId, id);
}

/** OPEN to DISMISSED, or back. */
async function move(tenantId: string, id: string, from: AiRepGapStatus, data: Prisma.AiRepKnowledgeGapUpdateManyMutationInput, refused: string) {
  const moved = await prisma.aiRepKnowledgeGap.updateMany({ where: { id, tenantId, status: from }, data });
  const gap = await view(tenantId, id);
  if (!moved.count) throw new BadRequestError(refused);
  return gap;
}

export const dismissGap = (tenantId: string, userId: string, id: string) =>
  move(tenantId, id, 'OPEN', { status: 'DISMISSED', closedAt: new Date(), closedByUserId: userId }, 'Only an open question can be dismissed.');

export const restoreGap = (tenantId: string, _userId: string, id: string) =>
  move(tenantId, id, 'DISMISSED', { status: 'OPEN', closedAt: null, closedByUserId: null }, 'Only a dismissed question can be restored.');

// ---------------------------------------------------------------- the report

/** The Results block for [from, to). Never measured (switched off and nothing ever kept): null, not zero. */
export async function gapsReport(tenantId: string, range: { from: Date; to: Date }): Promise<GapsReport> {
  const [enabled, ever] = await Promise.all([switchedOn(tenantId), prisma.aiRepKnowledgeGap.findFirst({ where: { tenantId }, select: { id: true } })]);
  if (!enabled && !ever) return { enabled, measured: false, handovers: null, questions: null, leads: null, openNow: null, answered: null, top: [] };

  const period = Prisma.sql`${gapEvents(tenantId)} AND x."createdAt" >= (${range.from.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND x."createdAt" < (${range.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const [[totals], top, openNow, answered] = await Promise.all([
    prisma.$queryRaw<Array<{ handovers: bigint; questions: bigint; leads: bigint }>>(Prisma.sql`
      SELECT count(*) AS handovers, count(DISTINCT x.metadata->>'gapId') AS questions, count(DISTINCT x."leadId") AS leads FROM ${period}`),
    prisma.$queryRaw<Array<{ id: string; question: string; status: string; times: bigint; leads: bigint }>>(Prisma.sql`
      SELECT g.id, g.question, g.status, c.times, c.leads FROM
        (SELECT x.metadata->>'gapId' AS gap, count(*) AS times, count(DISTINCT x."leadId") AS leads FROM ${period} GROUP BY 1) c
      JOIN "AiRepKnowledgeGap" g ON g.id = c.gap AND g."tenantId" = ${tenantId}
      ORDER BY c.times DESC, g."lastAskedAt" DESC, g.id
      LIMIT ${MAX_TOP}`),
    prisma.aiRepKnowledgeGap.count({ where: { tenantId, status: 'OPEN' } }),
    prisma.aiRepKnowledgeGap.count({ where: { tenantId, answeredAt: { gte: range.from, lt: range.to } } }),
  ]);
  return {
    enabled,
    measured: true,
    handovers: Number(totals?.handovers ?? 0),
    questions: Number(totals?.questions ?? 0),
    leads: Number(totals?.leads ?? 0),
    openNow,
    answered,
    top: top.map((r) => ({ id: r.id, question: r.question, timesAsked: Number(r.times), leadCount: Number(r.leads), status: r.status as AiRepGapStatus })),
  };
}
