// From an agreement to a client. A lead becomes a client only on proof: a quote or proposal they accepted, an invoice they
// paid, or their own written yes to buying. Interest, a meeting or a yes on the phone is not proof (after a call the AI asks
// for a written yes). With convertMode ASK the owner decides; with AUTO the AI makes the client once the details are there.

import { prisma } from '../../config/database';
import { logger } from '../../common/utils/logger';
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

export type Agreed =
  | { kind: 'ready'; closing: Closing }
  | { kind: 'ask'; question: string }
  | { kind: 'person'; reason: string };

const keep = async (enrollment: Enrollment, closing: Closing) => {
  await prisma.aiRepEnrollment.updateMany({ where: { id: enrollment.id, tenantId: enrollment.tenantId }, data: { closing: closing as object } });
  Object.assign(enrollment, { closing });
};

/** The thinking step read a yes to buying. `said` is what the lead wrote: the yes must really be in it. */
export async function leadAgreed(input: { enrollment: Enrollment; settings: { convertMode?: string; mode: string }; words: string; said: string; now: Date }): Promise<Agreed> {
  const { enrollment, settings, now } = input;
  const earlier = storedClosing(enrollment.closing);
  const words = plainWords(input.words);
  if (!earlier && (words.length < 2 || !` ${plainWords(input.said)} `.includes(` ${words} `))) {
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
  const missing = missingForClient(lead, Boolean(closing.askedAt));
  if (missing.length) {
    if (closing.askedAt) return { kind: 'person', reason: `agreed to buy ("${closing.evidence}"), but we still do not have ${missing.join(' and ')}` };
    await keep(enrollment, { ...closing, askedAt: now.toISOString() });
    return { kind: 'ask', question: `Thank you, that is great news. To set everything up, could you tell me ${missing.join(' and ')}?` };
  }
  if (settings.convertMode !== 'AUTO' || settings.mode === 'APPROVE_FIRST') {
    return { kind: 'person', reason: `agreed to buy: "${closing.evidence}". Check it, then use Convert on the lead to make them a client` };
  }
  return { kind: 'ready', closing };
}

/** Makes the client and ends the run. False when it could not be done (the owner then has it). */
export async function makeClient(enrollment: Enrollment, closing: Closing, now: Date): Promise<boolean> {
  const lead = await loadLead(enrollment.tenantId, enrollment.leadId);
  if (!lead) return false;
  let clientId = lead.convertedToClientId;
  if (!lead.converted) {
    try {
      const business = Boolean((lead.companyName || lead.organization || '').trim());
      const made = await leadsService.convertToClient(lead.id, enrollment.tenantId, { clientType: business ? 'COMPANY' : 'INDIVIDUAL', createContact: true }, enrollment.ownerUserId);
      clientId = made.clientId;
    } catch (error) {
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

type Found = Pick<Closing, 'source' | 'evidence'> & { known: boolean };

/** Leads the AI worked on who accepted a quote or proposal, or paid an invoice of their deal. */
export async function sweepWon(now: Date): Promise<number> {
  const on = await prisma.aiRepSettings.findMany({ where: { enabled: true, paused: false, convertMode: { in: ['ASK', 'AUTO'] } }, select: { tenantId: true, convertMode: true } });
  const since = new Date(now.getTime() - PROOF_DAYS * DAY);
  let done = 0;
  for (const { tenantId, convertMode } of on) {
    const worked = { tenantId, leadId: { not: null }, lead: { is: { converted: false, doNotContact: false } } };
    const [quotes, proposals, invoices] = await Promise.all([
      prisma.quote.findMany({ where: { ...worked, status: { in: ['ACCEPTED', 'SIGNED'] }, updatedAt: { gte: since } }, select: { leadId: true, clientId: true, quoteNumber: true }, orderBy: { updatedAt: 'desc' }, take: SWEEP_LEADS }),
      prisma.proposal.findMany({ where: { ...worked, status: 'ACCEPTED', updatedAt: { gte: since } }, select: { leadId: true, clientId: true, proposalNumber: true }, orderBy: { updatedAt: 'desc' }, take: SWEEP_LEADS }),
      prisma.invoice.findMany({ where: { tenantId, status: 'PAID', paidAt: { gte: since }, project: { is: { leadId: { not: null } } } }, select: { invoiceNumber: true, project: { select: { leadId: true } } }, orderBy: { paidAt: 'desc' }, take: SWEEP_LEADS }),
    ]);
    const proof = new Map<string, Found>();
    for (const p of proposals) if (p.leadId) proof.set(p.leadId, { source: 'PROPOSAL', evidence: p.proposalNumber, known: Boolean(p.clientId) });
    for (const q of quotes) if (q.leadId) proof.set(q.leadId, { source: 'QUOTE', evidence: q.quoteNumber, known: Boolean(q.clientId) });
    for (const i of invoices) if (i.project?.leadId) proof.set(i.project.leadId, { source: 'INVOICE', evidence: i.invoiceNumber, known: true });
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
      const missing = missingForClient(lead, true);
      const handled = () => keep(run, { ...closing, handledAt: now.toISOString() });
      // The document already belongs to a client record: a second one must not be made next to it.
      if (convertMode === 'AUTO' && !missing.length && !known) {
        if (await makeClient(run, closing, now)) done++;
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
