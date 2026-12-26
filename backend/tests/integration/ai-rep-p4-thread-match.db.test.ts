/**
 * AI Sales Rep Phase 4 D3: reply matching by thread, on a real database and through the real engine. A colleague answers
 * an AI email from another address (In-Reply-To or References): with the switch off nothing happens (as before); with it
 * on the reply is linked to the lead, handed to a person (never answered by the AI), and counted on the Results tab.
 * The owner's own copy and another tenant's mail are never matched. The classifier, the sending and the guard are stubbed
 * (no model call, nothing sent). Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
const classified: string[] = [];
jest.mock('../../src/modules/ai-rep/ai-rep.replies', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.replies'),
  classifyReply: jest.fn(async (_t: string, input: { reply: string }) => {
    classified.push(input.reply);
    // The newest message decides, as the prompt says.
    if (input.reply.split('--- Earlier')[0].includes('STOP')) return { category: 'unsubscribe', summary: 'asks to stop', answer: null, confident: true };
    if (input.reply.includes('AWAY')) return { category: 'out_of_office', summary: 'away', answer: null, confident: true };
    if (input.reply.includes('QUESTION')) {
      return { category: 'question', summary: 'asks the price', answer: { subject: 'Re: Hello', body: 'It is 10 dollars.' }, confident: true };
    }
    return { category: 'interested', summary: 'wants to talk', answer: null, confident: true };
  }),
}));
const sendAsOwner = jest.fn(async () => ({ id: undefined }));
jest.mock('../../src/modules/ai-rep/ai-rep.writer', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.writer'),
  sendAsOwner: (...a: unknown[]) => (sendAsOwner as any)(...a),
}));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
}));

const d = dbEnabled() ? describe : describe.skip;

d('AI Sales Rep reply matching by thread (P4 D3)', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  const { imapService } = require('../../src/common/services/imap.service');
  const { simpleParser } = require('mailparser');
  const { updateSettings } = require('../../src/modules/ai-rep/ai-rep.settings');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const KNOWLEDGE = { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] };
  const NOW = new Date('2026-12-09T15:00:00Z');
  const STARTED = new Date('2026-12-02T00:00:00Z');

  afterAll(async () => {
    for (const o of owners) await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    classified.length = 0;
    sendAsOwner.mockClear();
  });

  /** A tenant, a lead, an ACTIVE enrollment (not due) and one AI email sent to the lead with a known message id. */
  async function world(threadMatchEnabled: boolean) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({ data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', knowledge: KNOWLEDGE, sendDays: [0, 1, 2, 3, 4, 5, 6], threadMatchEnabled } });
    const tag = randomUUID().slice(0, 8);
    const lead = await prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'Lena', lastName: 'Lead', email: `lena-${tag}@acme-qa.com`, timezone: 'America/Toronto' } });
    const enrollment = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'ACTIVE', step: 1, startedAt: STARTED, nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-20T00:00:00Z') },
    });
    const messageId = `<ai-${tag}@zodo-qa.test>`;
    const sent = await prisma.email.create({
      data: { tenantId: o.tenantId, messageId, fromAddress: o.email, toAddresses: [{ email: lead.email, name: '' }], subject: 'Hello', bodyText: 'Body', status: 'SENT', folder: 'SENT', sentAt: new Date('2026-12-03T14:00:00Z'), receivedAt: new Date('2026-12-03T14:00:00Z'), leadId: lead.id },
    });
    await prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: enrollment.id, leadId: lead.id, type: 'EMAIL_SENT', summary: 'sent', channel: 'EMAIL', emailId: sent.id, metadata: { step: 1 }, createdAt: new Date('2026-12-03T14:00:00Z') } });
    return { o, lead, enrollment, messageId, tag };
  }
  const received = (tenantId: string, extra: Record<string, unknown>) =>
    prisma.email.create({ data: { tenantId, toAddresses: [{ email: 'owner@zodo-qa.test', name: '' }], subject: 'Re: Hello', status: 'RECEIVED', folder: 'INBOX', receivedAt: new Date('2026-12-05T10:00:00Z'), ...extra } });

  it('is off by default and editable in the settings (owner saves it per tenant)', async () => {
    const o = await seedOwner(prisma);
    owners.push(o);
    const created = await prisma.aiRepSettings.create({ data: { tenantId: o.tenantId } });
    expect(created.threadMatchEnabled).toBe(false);
    const saved = await updateSettings(o.tenantId, o.userId, { threadMatchEnabled: true });
    expect(saved.threadMatchEnabled).toBe(true);
    await expect(updateSettings(o.tenantId, o.userId, { threadMatchEnabled: 'yes' })).rejects.toThrow(/threadMatchEnabled/);
  });

  it('a real incoming message is stored by the mailbox poller with its References ids, and is then linked by them', async () => {
    const w = await world(true);
    const account = await prisma.mailAccount.findFirst({ where: { tenantId: w.o.tenantId } });
    const raw = [
      `From: Boss <boss-${w.tag}@acme-qa.com>`, `To: ${w.o.email}`, 'Subject: Re: Hello', 'Date: Sat, 05 Dec 2026 10:00:00 +0000', `Message-ID: <in-${w.tag}@acme-qa.com>`,
      `In-Reply-To: <forward-${w.tag}@acme-qa.com>`, `References: ${w.messageId}`, ` <forward-${w.tag}@acme-qa.com>`, '', 'Call me', '',
    ].join('\r\n');
    const parsed = await simpleParser(raw);
    expect(await imapService._storeEmail(w.o.tenantId, w.o.userId, account?.id ?? null, parsed, 'INBOX', { notifyIncoming: false })).toBe(1);
    const stored = await prisma.email.findFirst({ where: { tenantId: w.o.tenantId, status: 'RECEIVED' } });
    expect(stored).toMatchObject({ threadId: `<forward-${w.tag}@acme-qa.com>`, referenceIds: [w.messageId, `<forward-${w.tag}@acme-qa.com>`] });
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).toBe('reply');
    expect((await prisma.email.findUnique({ where: { id: stored.id } })).leadId).toBe(w.lead.id);
  });

  it('off: a colleague reply in the thread is not picked up (exactly as before)', async () => {
    const w = await world(false);
    const r = await received(w.o.tenantId, { fromAddress: `boss-${w.tag}@acme-qa.com`, threadId: w.messageId, bodyText: 'Call me' });
    const out = await processEnrollment(w.enrollment.id, NOW);
    expect(out.outcome).not.toBe('reply');
    expect(classified).toEqual([]);
    expect((await prisma.email.findUnique({ where: { id: r.id } })).leadId).toBeNull();
    expect((await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } })).status).toBe('ACTIVE');
  });

  it('on: a colleague reply by In-Reply-To is linked to the lead, logged as a thread match and handed to a person', async () => {
    const w = await world(true);
    const boss = `boss-${w.tag}@acme-qa.com`;
    const r = await received(w.o.tenantId, { fromAddress: boss, threadId: w.messageId, bodyText: 'We are keen, call me' });
    const out = await processEnrollment(w.enrollment.id, NOW);
    expect(out.outcome).toBe('reply');
    expect(classified).toHaveLength(1);
    const ev = await prisma.aiRepEvent.findFirst({ where: { tenantId: w.o.tenantId, type: 'REPLY_RECEIVED' } });
    expect(ev).toMatchObject({ emailId: r.id, channel: 'EMAIL' });
    expect(ev.metadata).toMatchObject({ category: 'interested', matchedBy: 'THREAD', linkedByThread: 1, fromAddress: boss });
    expect(ev.summary).toContain(`from ${boss}, linked by the email thread`);
    expect((await prisma.email.findUnique({ where: { id: r.id } })).leadId).toBe(w.lead.id);
    const e = await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } });
    expect(e).toMatchObject({ status: 'WAITING_HUMAN', outcome: 'INTERESTED' });
    expect(e.lastInboundAt.toISOString()).toBe('2026-12-05T10:00:00.000Z');
    // The lead's timeline shows it.
    expect(await prisma.leadActivity.count({ where: { leadId: w.lead.id, title: { contains: 'linked by the email thread' } } })).toBeGreaterThan(0);
  });

  it('on: a question from another address (found by References) is never answered by the AI', async () => {
    const w = await world(true);
    await received(w.o.tenantId, { fromAddress: `me-${w.tag}@gmail-qa.com`, threadId: '<some-other@acme-qa.com>', referenceIds: ['<x@y>', w.messageId], bodyText: 'QUESTION what does it cost?' });
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).toBe('reply');
    expect(sendAsOwner).not.toHaveBeenCalled();
    const e = await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } });
    expect(e.status).toBe('WAITING_HUMAN');
    expect(e.pendingDraft).toBeNull(); // an approved draft would go to the lead's address, not to the one who asked
    const hand = await prisma.aiRepEvent.findFirst({ where: { tenantId: w.o.tenantId, type: 'HANDOVER' } });
    expect(hand.summary).toContain('from another address');
  });

  it('on: the lead\'s own question is still answered by the AI (address match unchanged)', async () => {
    const w = await world(true);
    await received(w.o.tenantId, { fromAddress: w.lead.email.toUpperCase(), threadId: w.messageId, bodyText: 'QUESTION what does it cost?' });
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).toBe('reply');
    expect(sendAsOwner).toHaveBeenCalledTimes(1);
    const ev = await prisma.aiRepEvent.findFirst({ where: { tenantId: w.o.tenantId, type: 'REPLY_RECEIVED' } });
    expect(ev.metadata.matchedBy).toBeUndefined();
  });

  it('on: the owner\'s own copy in the thread, a bounce and another tenant\'s mail are never matched', async () => {
    const w = await world(true);
    const other = await world(true);
    // The owner's own address (a user of this tenant) in the thread.
    await received(w.o.tenantId, { fromAddress: w.o.email.toUpperCase(), threadId: w.messageId, bodyText: 'my own note' });
    // Another tenant has a reply naming this tenant's message id: it stays there.
    const foreign = await received(other.o.tenantId, { fromAddress: `x-${w.tag}@acme-qa.com`, threadId: w.messageId, bodyText: 'not yours' });
    // A delivery failure notice names the AI email as well, but nobody replied.
    await received(w.o.tenantId, { fromAddress: 'mailer-daemon@acme-qa.com', threadId: w.messageId, bodyText: 'Undeliverable' });

    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).not.toBe('reply');
    expect(classified).toEqual([]);
    expect((await prisma.email.findUnique({ where: { id: foreign.id } })).leadId).toBeNull();
  });

  it('on: a colleague\'s away message keeps the plan as it was (the lead is not away)', async () => {
    const w = await world(true);
    await received(w.o.tenantId, { fromAddress: `boss-${w.tag}@acme-qa.com`, threadId: w.messageId, bodyText: 'AWAY until Monday' });
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).toBe('reply');
    const e = await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } });
    expect(e).toMatchObject({ status: 'ACTIVE' });
    expect(e.nextActionAt.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(e.lastInboundAt.toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(await prisma.aiRepEvent.count({ where: { tenantId: w.o.tenantId, type: 'RESCHEDULED' } })).toBe(0);
  });

  it('on: a new reply to an email of an earlier run of the same lead is linked too', async () => {
    const w = await world(true);
    const oldSent = await prisma.email.create({ data: { tenantId: w.o.tenantId, messageId: `<old-${w.tag}@zodo-qa.test>`, fromAddress: w.o.email, toAddresses: [], subject: 'Old', status: 'SENT', folder: 'SENT' } });
    await prisma.aiRepEvent.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'EMAIL_SENT', summary: 'old run', channel: 'EMAIL', emailId: oldSent.id, createdAt: new Date('2026-11-01T00:00:00Z') } });
    await received(w.o.tenantId, { fromAddress: `boss-${w.tag}@acme-qa.com`, threadId: oldSent.messageId, bodyText: 'Call me' });
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).toBe('reply');
  });

  it('on: a colleague\'s away message after the lead\'s own yes does not hide it; each is handled in its own check', async () => {
    const w = await world(true);
    await received(w.o.tenantId, { fromAddress: w.lead.email, threadId: w.messageId, bodyText: 'Yes, call me' });
    await received(w.o.tenantId, { fromAddress: `boss-${w.tag}@acme-qa.com`, threadId: w.messageId, bodyText: 'AWAY', receivedAt: new Date('2026-12-05T11:00:00Z') });
    await processEnrollment(w.enrollment.id, NOW);
    let e = await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } });
    expect(e).toMatchObject({ status: 'WAITING_HUMAN', outcome: 'INTERESTED' });
    expect(classified).toHaveLength(1);
    expect(classified[0]).not.toContain('AWAY');
    await processEnrollment(w.enrollment.id, NOW);
    e = await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } });
    expect(e).toMatchObject({ status: 'WAITING_HUMAN', outcome: 'INTERESTED' });
    expect(classified).toHaveLength(2);
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).not.toBe('reply');
  });

  it('on: a request to stop from another address stops the plan and blocks both addresses, in this tenant only', async () => {
    const w = await world(true);
    const me = `me-${w.tag}@gmail-qa.com`;
    await received(w.o.tenantId, { fromAddress: me, threadId: w.messageId, bodyText: 'STOP emailing me' });
    await processEnrollment(w.enrollment.id, NOW);
    expect(await prisma.aiRepEnrollment.findUnique({ where: { id: w.enrollment.id } })).toMatchObject({ status: 'STOPPED', outcome: 'OPTED_OUT' });
    const rows = await prisma.emailSuppression.findMany({ where: { email: { in: [me, w.lead.email] } }, select: { tenantId: true, email: true } });
    expect(rows.map((x: { email: string }) => x.email).sort()).toEqual([me, w.lead.email].sort());
    expect(rows.every((x: { tenantId: string }) => x.tenantId === w.o.tenantId)).toBe(true);
  });

  it('on: another lead the AI is working who writes in this thread is left to that lead\'s own enrollment', async () => {
    const w = await world(true);
    const colleague = await prisma.lead.create({ data: { tenantId: w.o.tenantId, firstName: 'Cole', lastName: 'Lead', email: `cole-${w.tag}@acme-qa.com` } });
    await prisma.aiRepEnrollment.create({ data: { tenantId: w.o.tenantId, leadId: colleague.id, ownerUserId: w.o.userId, status: 'ACTIVE', step: 1, startedAt: STARTED, nextActionType: 'EMAIL', nextActionAt: new Date('2026-12-20T00:00:00Z') } });
    const r = await received(w.o.tenantId, { fromAddress: colleague.email, threadId: w.messageId, bodyText: 'Call me' });
    expect((await processEnrollment(w.enrollment.id, NOW)).outcome).not.toBe('reply');
    expect(classified).toEqual([]);
    expect((await prisma.email.findUnique({ where: { id: r.id } })).leadId).toBeNull();
  });

  it('the Results tab counts email replies and those matched by thread, per tenant', async () => {
    const w = await world(true);
    const other = await world(true);
    await received(w.o.tenantId, { fromAddress: `boss-${w.tag}@acme-qa.com`, threadId: w.messageId, bodyText: 'Call me' });
    await processEnrollment(w.enrollment.id, NOW);
    // One ordinary reply event in the same tenant and one thread match in another tenant.
    await prisma.aiRepEvent.create({ data: { tenantId: w.o.tenantId, enrollmentId: w.enrollment.id, leadId: w.lead.id, type: 'REPLY_RECEIVED', summary: 'x', channel: 'EMAIL', metadata: { category: 'other' }, createdAt: new Date('2026-12-06T00:00:00Z') } });
    await prisma.aiRepEvent.create({ data: { tenantId: other.o.tenantId, enrollmentId: other.enrollment.id, leadId: other.lead.id, type: 'REPLY_RECEIVED', summary: 'x', channel: 'EMAIL', metadata: { matchedBy: 'THREAD', linkedByThread: 1 }, createdAt: new Date('2026-12-06T00:00:00Z') } });

    const report = await getResults(w.o.tenantId, { from: '2026-12-01', to: '2026-12-31' }, new Date('2026-12-31T12:00:00Z'));
    expect(report.threadMatch).toEqual({ enabled: true, emailReplies: 2, byThread: 1, leadsByThread: 1 });
    const empty = await getResults(w.o.tenantId, { from: '2026-11-01', to: '2026-11-30' }, new Date('2026-12-31T12:00:00Z'));
    expect(empty.threadMatch).toEqual({ enabled: true, emailReplies: 0, byThread: 0, leadsByThread: 0 });
    await prisma.aiRepSettings.update({ where: { tenantId: w.o.tenantId }, data: { threadMatchEnabled: false } });
    expect((await getResults(w.o.tenantId, { from: '2026-12-01', to: '2026-12-31' }, new Date('2026-12-31T12:00:00Z'))).threadMatch.enabled).toBe(false);
  });
});
