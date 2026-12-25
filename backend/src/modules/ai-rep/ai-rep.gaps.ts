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

// ---------------------------------------------------------------- cleaning and grouping

/** A person or a negotiation, not a missing fact: never a gap, whatever the model says. */
const FOR_A_PERSON =
  /\b(discounts?|contracts?|complain\w*|complaints?|lawyers?|attorneys?|legal|lawsuits?|sue)\b|\b(speak|talk|chat)\s+(to|with)\s+(a\s+|an\s+|your\s+)?(real\s+)?(person|human|someone|somebody|manager|representative|rep)\b|\breal person\b/i;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Names that are also everyday words. Such a word is taken out only where it is clearly used as the person's name. */
const WORD_NAMES = new Set(
  ('april art august autumn banks bell best bill black bond brown bush case cash chase cloud cook day drew english faith field ford frank free french glass grace grant gray green ' +
    'guy hall hand high hill hope house hunter joy june king lake land law light little long love main march mark may mayor miles moon new page park pat penny price ray rice rich ' +
    'rose sales savage short small snow stone summer sunny support team trial van wade ward waters web west north south east white will winter wise wood young ' +
    'access basic business card data design digital global growth link media premium pro smart solutions standard store systems tech trade')
    .split(' '),
);

/** Dates and year ranges have as many digits as a phone number but are part of the question. */
const DATES = /(?<![\d+][-.]?)(?:(?:19|20)\d\d([-.])\d{1,2}\1\d{1,2}|\d{1,2}([-.])\d{1,2}\2(?:19|20)\d\d|(?:19|20)\d\d\s?-\s?(?:19|20)\d\d)(?![-.]?\d)/g;

/** Takes out what looks like a phone number; dates and round quantities ("1000000 records") stay. */
function dropPhones(text: string): string {
  const dates: string[] = [];
  return text
    .replace(DATES, (date) => `\ue000${String.fromCharCode(0xe100 + dates.push(date) - 1)}`)
    .replace(/\+?\d(?:[\s().-]*\d){6,}/g, (found) => (/^(?:[1-9]\d{0,5}000|[1-9]\d{0,2}(?: \d{3})* 000)$/.test(found) && found.replace(/\D/g, '').length <= 9 ? found : ' '))
    .replace(/\ue000(.)/g, (_mark, index: string) => dates[index.charCodeAt(0) - 0xe100] ?? '');
}

/** The lead's own name and company, out of the question. */
function dropNames(text: string, lead: { firstName?: string | null; lastName?: string | null; companyName?: string | null }): string {
  const [first, last, company] = [lead.firstName, lead.lastName, lead.companyName].map((n) => (n || '').trim());
  const word = (pattern: string, flags = 'giu') => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])(['\u2019]s)?`, flags);
  let out = text;
  if (first && last) out = out.replace(word(`${escape(first)}\\s+${escape(last)}|${escape(last)},\\s*${escape(first)}`), ' ');
  for (const name of [company, first, last]) {
    if (name.length < 2) continue;
    if (!WORD_NAMES.has(name.toLowerCase())) {
      out = out.replace(word(escape(name)), ' ');
      continue;
    }
    // "Mr Price", "I am Will", "this is May": a name. "What is the price?", "Will it work?": not.
    const written = escape(name[0].toUpperCase() + name.slice(1).toLowerCase());
    out = out.replace(new RegExp(`(\\b(?:[Mm]rs?|[Mm]s|[Dd]r)\\.?\\s+|\\b(?:[Ii] am|[Ii][\u2019']m|[Mm]y name is|[Tt]his is)\\s+)${written}(?![\\p{L}\\p{N}])`, 'gu'), '$1');
  }
  return out;
}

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
    .replace(/[^\s,;()]+@[^\s,;()]+/g, ' ');
  text = dropNames(dropPhones(text), context.lead);
  text = text.replace(/\s+/g, ' ').replace(/ ([?.!,])/g, '$1').trim().slice(0, MAX_QUESTION).trim();
  if (!/\p{L}{2}/u.test(text) || FOR_A_PERSON.test(text)) return null;
  return text;
}

/** Only words with no meaning of their own. "US" and "IT" written in capitals are kept (see gapKey). */
const FILLER = new Set(
  ('a an the is are am was were be been do does did doing can could will would shall should may might you your yours we our us i my me it its ' +
    'this that these those there any some of for to in on at by with and or so please kindly what whats which how about have has had get gets tell know')
    .split(' '),
);
const PRICE_WORDS = new Set(['price', 'prices', 'priced', 'pricing', 'cost', 'costs', 'costing', 'fee', 'fees', 'rate', 'rates', 'charge', 'charges']);

/**
 * The question reduced to its words: the same question in other words order or with other filler gives the same key.
 * Only the same key joins two questions.
 */
export function gapKey(question: string): string {
  const plain = question
    .replace(/(?<![\p{L}\p{N}])U\.?S\.?(?:A\.?)?(?![\p{L}\p{N}])/gu, ' usa ')
    .replace(/(?<![\p{L}\p{N}])IT(?![\p{L}\p{N}'\u2019])/gu, ' infotech ')
    .normalize('NFKD')
    // Accents come off Latin letters only: in other scripts the marks are vowels and tones.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    // "How much" asks for a price ("how much is Premium", "how much does it cost"), not for a quantity ("how much storage").
    .replace(/\bhow much (do|does|will|would) (.*?)\b(cost|charge|be)\b/g, 'price $2')
    .replace(/\bhow much(?= (is|are|for)\b(?! (included|there|left|allowed|available))|$)/g, 'price');
  const words = plain.split(' ').filter((w) => w && !FILLER.has(w)).map((w) => (PRICE_WORDS.has(w) ? 'price' : w));
  return words.length ? [...new Set(words)].sort().join(' ') : plain;
}

/** Keeps one asked question and returns its id (null when it could not be kept: the hand-over goes on). */
export async function recordGap(tenantId: string, question: string, now: Date = new Date()): Promise<string | null> {
  try {
    const key = gapKey(question);
    if (!key) return null;
    let found = await prisma.aiRepKnowledgeGap.findUnique({ where: { tenantId_key: { tenantId, key } }, select: { id: true } });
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
