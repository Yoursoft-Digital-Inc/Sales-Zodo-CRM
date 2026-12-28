// From an agreement to a client. A lead becomes a client only on proof: a quote or proposal they accepted, an invoice they
// paid, or their own written yes to buying. Interest, a meeting or a yes on the phone is not proof (after a call the AI asks
// for a written yes). With convertMode ASK the owner decides; with AUTO the AI makes the client once the details are there.

import { prisma } from '../../config/database';
import { logger } from '../../common/utils/logger';
import { BadRequestError } from '../../common/errors/HttpErrors';
import { fullAutopilot } from './ai-rep.autopilot';
import { leadsService } from '../leads/leads.service';
import { createOwnerTask, Enrollment, handOver, leadName, NOT_STOPPED_BY_USER, notifyOwner, save } from './ai-rep.actions';
import { logEvent } from './ai-rep.events';
import { assertLease } from './ai-rep.lease';
import { plainWords } from './ai-rep.text';

const DAY = 24 * 60 * 60_000;
const PROOF_DAYS = 60;
const SWEEP_LEADS = 200;
const CUT_OFF_MS = 10 * 60_000;

export interface Closing {
  source: 'WRITTEN_YES' | 'QUOTE' | 'PROPOSAL' | 'INVOICE';
  /** Their own words, or the number of the document. */
  evidence: string;
  at: string;
  /** When they were asked for a missing detail. */
  askedAt?: string;
  /** How often they were asked (more than once only in full autopilot). */
  asks?: number;
  /** The client was made, or the owner was told. Without it the work was cut off and is done again. */
  handledAt?: string;
}

export const storedClosing = (value: unknown): Closing | null =>
  value && typeof value === 'object' && typeof (value as Closing).evidence === 'string' && typeof (value as Closing).source === 'string' ? (value as Closing) : null;

const CLIENT_LEAD = { id: true, firstName: true, lastName: true, companyName: true, organization: true, email: true, phone: true, mobileNo: true, converted: true, convertedToClientId: true } as const;
const loadLead = (tenantId: string, id: string) => prisma.lead.findFirst({ where: { id, tenantId }, select: CLIENT_LEAD });
type ClientLead = NonNullable<Awaited<ReturnType<typeof loadLead>>>;

/** What a client record still needs. The business name is asked for once; without one the client is a person. */
export function missingForClient(lead: Pick<ClientLead, 'firstName' | 'lastName' | 'companyName' | 'organization' | 'email' | 'phone' | 'mobileNo'>, asked = false): string[] {
  const company = (lead.companyName || lead.organization || '').trim();
  return [
    !lead.lastName?.trim() || !lead.firstName?.trim() || lead.firstName.trim() === company ? 'your full name' : '',
    !asked && !company ? 'the name of your business (or tell us it is for yourself)' : '',
    !lead.email?.trim() && !lead.phone?.trim() && !lead.mobileNo?.trim() ? 'an email address or phone number' : '',
  ].filter(Boolean);
}

/** Full autopilot, once they were asked: a first name and a business are enough for a client record. */
const enoughName = (lead: ClientLead): boolean => {
  const company = (lead.companyName || lead.organization || '').trim();
  return Boolean(company && lead.firstName?.trim() && lead.firstName.trim() !== company);
};
const MAX_ASKS = 3;

export type Agreed =
  | { kind: 'ready'; closing: Closing }
  | { kind: 'ask'; question: string }
  | { kind: 'person'; reason: string };

const keep = async (enrollment: Enrollment, closing: Closing) => {
  await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: { closing: closing as object } });
  Object.assign(enrollment, { closing });
};

/** The thinking step read a yes to buying. `said` is what the lead wrote: the yes must really be in it. */
export async function leadAgreed(input: { enrollment: Enrollment; settings: { convertMode?: string; mode: string; fullAutopilot?: boolean }; words: string; said: string; now: Date }): Promise<Agreed> {
  const { enrollment, settings, now } = input;
  const full = fullAutopilot(settings);
  const earlier = storedClosing(enrollment.closing);
  const words = plainWords(input.words);
  if (!earlier && (words.length < 2 || !` ${plainWords(input.said)} `.includes(` ${words} `))) {
    if (full) return { kind: 'ask', question: 'I am glad to hear that. To be sure I understand you correctly: would you like to go ahead? If so, please answer "Yes, please go ahead" and I will set everything up.' };
    return { kind: 'person', reason: 'seems ready to buy, but did not say so in clear words' };
  }
  const closing: Closing = earlier ?? { source: 'WRITTEN_YES', evidence: input.words.trim().slice(0, 300), at: now.toISOString() };
  const lead = await loadLead(enrollment.tenantId, enrollment.leadId);
  if (!lead) return { kind: 'person', reason: 'agreed to buy, but the lead could not be read' };
  await assertLease(enrollment);
  if (!earlier) {
    await keep(enrollment, closing);
    await logEvent(enrollment, 'AGREED', `${leadName(lead)} agreed to buy: "${closing.evidence}"`, { metadata: { ...closing } });
  }
  const missing = full && closing.askedAt && enoughName(lead) ? [] : missingForClient(lead, Boolean(closing.askedAt));
  if (missing.length) {
    const asks = (closing.asks ?? (closing.askedAt ? 1 : 0)) + 1;
    if (closing.askedAt && !(full && asks <= MAX_ASKS)) return { kind: 'person', reason: `agreed to buy ("${closing.evidence}"), but we still do not have ${missing.join(' and ')}` };
    await keep(enrollment, { ...closing, askedAt: now.toISOString(), ...(full ? { asks } : {}) });
    return { kind: 'ask', question: `Thank you, that is great news. To set everything up, could you tell me ${missing.join(' and ')}?` };
  }
  if (settings.convertMode !== 'AUTO' || settings.mode === 'APPROVE_FIRST') {
    return { kind: 'person', reason: `agreed to buy: "${closing.evidence}". Check it, then use Convert on the lead to make them a client` };
  }
  return { kind: 'ready', closing };
}

/** Makes the client and ends the run. False when it could not be done (the owner then has it). */
export async function makeClient(enrollment: Enrollment, closing: Closing, now: Date, documentClientId?: string): Promise<boolean> {
  const lead = await loadLead(enrollment.tenantId, enrollment.leadId);
  if (!lead) return false;
  let clientId = lead.convertedToClientId;
  if (!lead.converted) {
    // The client already on the accepted or paid document is the one to use: no second record next to it.
    const link = (id: string | null) => prisma.lead.updateMany({ where: { id: lead.id, tenantId: enrollment.tenantId, converted: false }, data: { convertedToClientId: id } });
    try {
      if (documentClientId) await link(documentClientId);
      const business = Boolean((lead.companyName || lead.organization || '').trim());
      const made = await leadsService.convertToClient(lead.id, enrollment.tenantId, { clientType: business ? 'COMPANY' : 'INDIVIDUAL', createContact: true }, enrollment.ownerUserId);
      clientId = made.clientId;
    } catch (error) {
      if (documentClientId) await link(lead.convertedToClientId);
      logger.warn('[AI Rep] could not make the client', { leadId: lead.id, error: (error as Error).message });
      await keep(enrollment, closing);
      await handOver(enrollment, lead, `agreed to buy (${closing.evidence}), but the client could not be made automatically. Please convert the lead yourself`, { outcome: 'INTERESTED' });
      return false;
    }
  }
  await save(enrollment, { status: 'COMPLETED', outcome: 'CONVERTED', stopReason: null, endedAt: now, nextActionAt: null, closing: closing as object });
  const proof = { WRITTEN_YES: `they wrote "${closing.evidence}"`, QUOTE: `they accepted quote ${closing.evidence}`, PROPOSAL: `they accepted proposal ${closing.evidence}`, INVOICE: `they paid invoice ${closing.evidence}` }[closing.source];
  await logEvent(enrollment, 'CONVERTED', `${leadName(lead)} is now a client: ${proof}`, { metadata: { ...closing, clientId } });
  await notifyOwner(enrollment, `${leadName(lead)} is now a client`, `${proof[0].toUpperCase()}${proof.slice(1)}. Please welcome them and start the work.`);
  return true;
}

/**
 * A person lets the AI go on with a lead who already agreed or paid: the client is made now instead of selling on.
 * Null when nothing was agreed; otherwise whether it worked. Throws what is missing when only the lead's data stands in the way.
 */
export async function finishClosing(enrollment: Enrollment, now: Date, since: { personNeeded: boolean; lastWords: Date | null }): Promise<boolean | null> {
  const closing = storedClosing(enrollment.closing);
  const lead = closing ? await loadLead(enrollment.tenantId, enrollment.leadId) : null;
  if (!closing || !lead) return null;
  // A yes counts only while it is their last word: after it they may have complained or changed their mind.
  if (closing.source === 'WRITTEN_YES' && (since.personNeeded || (since.lastWords && since.lastWords > new Date(closing.askedAt ?? closing.at)))) return null;
  const missing = enoughName(lead) ? [] : missingForClient(lead, true);
  if (!lead.converted && missing.length) throw new BadRequestError(`This lead already agreed to buy. Add ${missing.join(' and ').replace(/your/g, 'their')} on the lead first, then try again`);
  const { tenantId } = enrollment;
  const select = { clientId: true } as const;
  const doc =
    closing.source === 'QUOTE' ? await prisma.quote.findFirst({ where: { tenantId, leadId: lead.id, quoteNumber: closing.evidence }, select })
    : closing.source === 'PROPOSAL' ? await prisma.proposal.findFirst({ where: { tenantId, leadId: lead.id, proposalNumber: closing.evidence }, select })
    : closing.source === 'INVOICE' ? await prisma.invoice.findFirst({ where: { tenantId, invoiceNumber: closing.evidence, project: { is: { leadId: lead.id } } }, select })
    : null;
  return makeClient(enrollment, closing, now, doc?.clientId ?? undefined);
}

type Found = Pick<Closing, 'source' | 'evidence'> & { known: string | null };

/** Leads the AI worked on who accepted a quote or proposal, or paid an invoice of their deal. */
export async function sweepWon(now: Date): Promise<number> {
  const on = await prisma.aiRepSettings.findMany({ where: { enabled: true, paused: false, convertMode: { in: ['ASK', 'AUTO'] } }, select: { tenantId: true, convertMode: true, mode: true, fullAutopilot: true } });
  const since = new Date(now.getTime() - PROOF_DAYS * DAY);
  let done = 0;
  for (const { tenantId, convertMode, ...rest } of on) {
    const full = fullAutopilot(rest);
    const worked = { tenantId, leadId: { not: null }, lead: { is: { converted: false, doNotContact: false } } };
    const [quotes, proposals, invoices] = await Promise.all([
      prisma.quote.findMany({ where: { ...worked, status: { in: ['ACCEPTED', 'SIGNED'] }, updatedAt: { gte: since } }, select: { leadId: true, clientId: true, quoteNumber: true }, orderBy: { updatedAt: 'desc' }, take: SWEEP_LEADS }),
      prisma.proposal.findMany({ where: { ...worked, status: 'ACCEPTED', updatedAt: { gte: since } }, select: { leadId: true, clientId: true, proposalNumber: true }, orderBy: { updatedAt: 'desc' }, take: SWEEP_LEADS }),
      prisma.invoice.findMany({ where: { tenantId, status: 'PAID', paidAt: { gte: since }, project: { is: { leadId: { not: null } } } }, select: { invoiceNumber: true, clientId: true, project: { select: { leadId: true } } }, orderBy: { paidAt: 'desc' }, take: SWEEP_LEADS }),
    ]);
    const proof = new Map<string, Found>();
    for (const p of proposals) if (p.leadId) proof.set(p.leadId, { source: 'PROPOSAL', evidence: p.proposalNumber, known: p.clientId });
    for (const q of quotes) if (q.leadId) proof.set(q.leadId, { source: 'QUOTE', evidence: q.quoteNumber, known: q.clientId });
    for (const i of invoices) if (i.project?.leadId) proof.set(i.project.leadId, { source: 'INVOICE', evidence: i.invoiceNumber, known: i.clientId });
    if (!proof.size) continue;
    const runs = await prisma.aiRepEnrollment.findMany({
      where: { tenantId, leadId: { in: [...proof.keys()] }, OR: [{ outcome: null }, { outcome: { notIn: ['CONVERTED', 'TAKEN_OVER'] } }], AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] }, NOT_STOPPED_BY_USER] },
    });
    for (const run of runs) {
      const { known, ...found } = proof.get(run.leadId) as Found;
      const before = storedClosing(run.closing);
      if (before?.source === found.source && before.evidence === found.evidence && (before.handledAt || now.getTime() - new Date(before.at).getTime() < CUT_OFF_MS)) continue; // done, or being done
      const lead = await loadLead(tenantId, run.leadId);
      if (!lead || lead.converted) continue;
      const closing: Closing = { ...found, at: now.toISOString() };
      // One process takes it: the other one finds the row changed.
      const taken = await prisma.aiRepEnrollment.updateMany({ where: { id: run.id, tenantId, updatedAt: run.updatedAt }, data: { closing: closing as object } });
      if (!taken.count) continue;
      Object.assign(run, { closing });
      const missing = full && enoughName(lead) ? [] : missingForClient(lead, true);
      const handled = () => keep(run, { ...closing, handledAt: now.toISOString() });
      // The document already belongs to a client record: a second one must not be made next to it. Full autopilot uses that record.
      if (convertMode === 'AUTO' && !missing.length && (!known || full)) {
        if (await makeClient(run, closing, now, known ?? undefined)) done++;
        await handled();
        continue;
      }
      const reason = `${{ QUOTE: 'accepted quote', PROPOSAL: 'accepted proposal', INVOICE: 'paid invoice', WRITTEN_YES: '' }[found.source]} ${found.evidence}. ${missing.length ? `Add ${missing.join(' and ').replace(/your/g, 'their')}, then` : 'Check it, then'} use Convert on the lead to make them a client${known ? '. A client record is already on that document: check that it is the same one' : ''}`;
      await handOver(run, lead, reason, { outcome: 'INTERESTED' });
      await createOwnerTask(run, lead, `This lead ${reason}.`);
      await handled();
    }
  }
  return done;
}
