/**
 * AI Sales Rep Phase 4 D5: re-engagement, criteria R1 to R14, on a real database through the real sweep, enroll, engine
 * and writer. No model call and nothing is sent: the model writer, the mail service, the thinking step and the send
 * guard are stubbed. Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL (a THROWAWAY database).
 */
import { randomUUID } from 'crypto';
import { cleanOwners, dbEnabled, seedOwner, SeededOwner } from './ai-rep-p4-helpers';

jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  openai: () => {
    throw new Error('test: no model');
  },
  countTokens: jest.fn(),
}));
const requests: any[] = [];
let subjects: string[] = [];
jest.mock('../../src/modules/sales-ai/write-email.service', () => ({
  writeEmailService: {
    write: jest.fn(async (_t: string, _u: string, _x: unknown, input: any) => {
      requests.push(input);
      return { subject: subjects.shift() ?? `Subject ${requests.length}`, bodyText: 'Body', bodyHtml: '<p>Body</p>' };
    }),
  },
}));
const sent: any[] = [];
jest.mock('../../src/modules/emails/emails.service', () => ({
  emailsService: {
    sendEmail: jest.fn(async (_t: string, _u: string, mail: any) => {
      sent.push(mail);
      return { id: undefined };
    }),
  },
}));
jest.mock('../../src/modules/ai-rep/ai-rep.step-brain', () => ({ decideStep: jest.fn(async () => null) }));
jest.mock('../../src/modules/ai-rep/ai-rep.guard', () => ({
  ...jest.requireActual('../../src/modules/ai-rep/ai-rep.guard'),
  check: jest.fn(async () => ({ ok: true })),
}));

const d = dbEnabled() ? describe : describe.skip;
const DAY = 86_400_000;

d('AI Sales Rep re-engagement (P4 D5)', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const reengage = require('../../src/modules/ai-rep/ai-rep.reengage');
  const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const { saveIntroTest } = require('../../src/modules/ai-rep/ai-rep.intro-test');
  const { getResults } = require('../../src/modules/ai-rep/reports/reports.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const KNOWLEDGE = { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] };
  const later = (days: number) => new Date(Date.now() + days * DAY);
  const ago = (days: number) => new Date(Date.now() - days * DAY);

  beforeEach(async () => {
    requests.length = 0;
    sent.length = 0;
    subjects = [];
    // The sweep looks at every business: the ones of earlier tests are switched off.
    await prisma.aiRepSettings.updateMany({ where: { tenantId: { in: owners.map((o) => o.tenantId) } }, data: { reengageEnabled: false } });
  });
  afterAll(async () => {
    for (const o of owners) {
      await prisma.salesCall.deleteMany({ where: { tenantId: o.tenantId } });
      await prisma.email.deleteMany({ where: { tenantId: o.tenantId } });
    }
    await cleanOwners(prisma, owners);
    await prisma.$disconnect();
  });

  async function tenant(settings: Record<string, unknown> = {}) {
    const o = await seedOwner(prisma, { timezone: 'America/Toronto' });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', knowledge: KNOWLEDGE, emailSteps: 2, stepGapDays: [0, 3], reengageEnabled: true, ...settings },
    });
    return o;
  }
  const set = (o: SeededOwner, data: Record<string, unknown>) => prisma.aiRepSettings.update({ where: { tenantId: o.tenantId }, data });
  const newLead = (o: SeededOwner, data: Record<string, unknown> = {}) =>
    prisma.lead.create({
      data: { tenantId: o.tenantId, firstName: 'R', lastName: 'Lead', email: `r-${randomUUID().slice(0, 8)}@reengage-qa.invalid`, status: 'NO_RESPONSE', assignedToId: o.employeeId, ...data },
    });
  /** A lead whose run ended with no response `days` ago and may come back. */
  async function finished(o: SeededOwner, days = 100, lead: Record<string, unknown> = {}, row: Record<string, unknown> = {}) {
    const l = await newLead(o, lead);
    const e = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: l.id, ownerUserId: o.userId, status: 'COMPLETED', outcome: 'NO_RESPONSE', step: 2, startedAt: ago(days + 5), endedAt: ago(days), reengageAllowed: true, ...row },
    });
    return { lead: l, e };
  }
  const row = (id: string) => prisma.aiRepEnrollment.findUnique({ where: { id } });
  const started = async (p: { e: { id: string } }) => Boolean((await row(p.e.id)).reengagedAt);
  const event = (o: SeededOwner, p: { lead: any; e: any }, type: string, metadata: Record<string, unknown> = {}, createdAt: Date = ago(101)) =>
    prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: p.e.id, leadId: p.lead.id, type, summary: 's', metadata, createdAt } });
  const run = async (id: string) => {
    await prisma.aiRepEnrollment.update({ where: { id }, data: { nextActionAt: ago(1) } });
    return processEnrollment(id, new Date());
  };
  const enrolledEvents = (o: SeededOwner) => prisma.aiRepEvent.count({ where: { tenantId: o.tenantId, type: 'ENROLLED' } });

  /** Adds a lead by hand and runs both emails and the ending through the engine. */
  async function firstRun(o: SeededOwner, lead?: any) {
    const l = lead ?? (await newLead(o, { status: 'NEW' }));
    const [r] = await aiRepService.enroll(o.tenantId, [l.id], { userId: o.userId });
    expect(r.enrolled).toBe(true);
    for (const outcome of ['sent', 'sent', 'completed']) expect((await run(r.enrollmentId)).outcome).toBe(outcome);
    return { lead: l, e: await row(r.enrollmentId) };
  }

  it('R1: switch off: the last email keeps its wording and nothing is marked or started', async () => {
    const o = await tenant({ reengageEnabled: false });
    const p = await firstRun(o);
    expect(requests[1].instruction).toContain('I will not keep emailing');
    expect(p.e.reengageAllowed).toBe(false);
    await reengage.sweepReengagement(later(100));
    expect(await started(p)).toBe(false);
    // Even a marked lead stays where it is while the switch is off.
    const marked = await finished(o);
    await reengage.sweepReengagement(new Date());
    expect(await started(marked)).toBe(false);
  });

  it('R2: a run with the switch on ends without a promise; day 59 no, day 60 yes, counted from the last contact', async () => {
    const o = await tenant();
    const p = await firstRun(o);
    expect(requests[1].instruction).toContain('this is my last email for now');
    expect(requests[1].instruction).not.toContain('I will not keep emailing');
    expect(p.e.reengageAllowed).toBe(true);
    await reengage.sweepReengagement(later(59.9));
    expect(await started(p)).toBe(false);
    await reengage.sweepReengagement(later(60.1));
    expect(await started(p)).toBe(true);

    // Somebody wrote to the lead by hand 10 days after the run ended: 60 days from that day. The email is not linked to the lead.
    const q = await finished(o, 65);
    await prisma.email.create({ data: { tenantId: o.tenantId, subject: 'by hand', fromAddress: 'sam@example.invalid', toAddresses: [{ email: q.lead.email.toUpperCase() }], folder: 'SENT', status: 'SENT', sentAt: ago(55) } });
    await reengage.sweepReengagement(new Date());
    expect(await started(q)).toBe(false);
    await reengage.sweepReengagement(later(5.1));
    expect(await started(q)).toBe(true);
  });

  it('R2: a logged call, a phone call by a person and a message also count as contact', async () => {
    const o = await tenant();
    const call = await finished(o);
    await prisma.salesCall.create({ data: { tenantId: o.tenantId, leadId: call.lead.id, outcome: 'No Answer', createdAt: ago(3) } });
    const log = await finished(o);
    await prisma.communicationLog.create({ data: { tenantId: o.tenantId, leadId: log.lead.id, type: 'PHONE_CALL', direction: 'OUTBOUND', content: 'x', to: '+14165550100', createdAt: ago(3) } });
    const text = await finished(o);
    await prisma.aiRepMessage.create({ data: { tenantId: o.tenantId, leadId: text.lead.id, channel: 'SMS', direction: 'OUTBOUND', sentBy: 'USER', body: 'hi', fromNumber: '+14165550111', toNumber: '+14165550112', createdAt: ago(3) } });
    await reengage.sweepReengagement(new Date());
    expect([await started(call), await started(log), await started(text)]).toEqual([false, false, false]);
    await reengage.sweepReengagement(later(58));
    expect([await started(call), await started(log), await started(text)]).toEqual([true, true, true]);
  });

  it('R3: every excluded lead stays, and a plain one next to them starts', async () => {
    const o = await tenant();
    const t = o.tenantId;
    const cases: Record<string, { lead: any; e: any }> = {};
    cases.doNotContact = await finished(o, 100, { doNotContact: true });
    cases.doNotEmail = await finished(o);
    await prisma.emailSuppression.create({ data: { tenantId: t, email: cases.doNotEmail.lead.email, reason: 'UNSUBSCRIBED' } });
    let n = 20;
    for (const [name, channel, reason] of [['callOptOut', 'PHONE', 'DO_NOT_CALL'], ['smsOptOut', 'SMS', 'OPT_OUT'], ['whatsappOptOut', 'WHATSAPP', 'MANUAL']]) {
      const number = `+141655501${n++}`;
      cases[name] = await finished(o, 100, { phone: number });
      await prisma.aiRepSuppression.create({ data: { tenantId: t, channel, value: number, reason } });
    }
    cases.saidNotInterested = await finished(o);
    await event(o, cases.saidNotInterested, 'STOPPED', { outcome: 'NOT_INTERESTED' });
    cases.optedOutBefore = await finished(o);
    await event(o, cases.optedOutBefore, 'STOPPED', { outcome: 'OPTED_OUT' });
    cases.repliedNo = await finished(o);
    await event(o, cases.repliedNo, 'REPLY_RECEIVED', { category: 'not_interested' });
    cases.noEmail = await finished(o, 100, { email: null });
    cases.personalEmail = await finished(o, 100, { email: `someone-${randomUUID().slice(0, 6)}@gmail.com` });
    cases.noOwner = await finished(o, 100, { assignedToId: null });
    cases.qualified = await finished(o, 100, { status: 'QUALIFIED' });
    cases.won = await finished(o, 100, { status: 'WON' });
    cases.wroteByEmail = await finished(o);
    await prisma.email.create({ data: { tenantId: t, subject: 'hello', fromAddress: cases.wroteByEmail.lead.email.toUpperCase(), toAddresses: [], folder: 'INBOX', status: 'RECEIVED', receivedAt: ago(20) } });
    cases.wroteByText = await finished(o);
    await prisma.aiRepMessage.create({ data: { tenantId: t, leadId: cases.wroteByText.lead.id, channel: 'SMS', direction: 'INBOUND', sentBy: 'LEAD', body: 'hi', fromNumber: '+14165550130', toNumber: '+14165550111', createdAt: ago(20) } });
    cases.calledIn = await finished(o);
    await prisma.communicationLog.create({ data: { tenantId: t, leadId: cases.calledIn.lead.id, type: 'PHONE_CALL', direction: 'INBOUND', content: 'x', to: 'us', createdAt: ago(20) } });
    cases.meeting = await finished(o);
    await prisma.aiRepMeeting.create({
      data: { tenantId: t, ownerUserId: o.userId, leadId: cases.meeting.lead.id, startsAt: later(2), endsAt: later(2.02), source: 'OWNER', guestName: 'R', manageToken: randomUUID() },
    });
    cases.calendar = await finished(o);
    await prisma.calendarEvent.create({ data: { tenantId: t, leadId: cases.calendar.lead.id, title: 'Visit', startTime: later(3), endTime: later(3.1) } });
    cases.interested = await finished(o, 100, {}, { outcome: 'INTERESTED' });
    cases.notInterested = await finished(o, 100, {}, { outcome: 'NOT_INTERESTED' });
    cases.optedOut = await finished(o, 100, {}, { outcome: 'OPTED_OUT' });
    cases.unreachable = await finished(o, 100, {}, { outcome: 'UNREACHABLE' });
    cases.takenOver = await finished(o, 100, {}, { outcome: 'TAKEN_OVER' });
    cases.booked = await finished(o, 100, {}, { outcome: 'MEETING_BOOKED' });
    cases.stopped = await finished(o, 100, {}, { status: 'STOPPED' });
    // A wrong number is not an opt-out.
    const control = await finished(o, 100, { phone: '+14165550140' });
    await prisma.aiRepSuppression.create({ data: { tenantId: t, channel: 'PHONE', value: '+14165550140', reason: 'WRONG_NUMBER' } });

    await reengage.sweepReengagement(new Date());
    const startedNames: string[] = [];
    for (const [name, p] of Object.entries(cases)) if (await started(p)) startedNames.push(name);
    expect(startedNames).toEqual([]);
    expect(await started(control)).toBe(true);
    expect(await enrolledEvents(o)).toBe(1);
    // A permanent reason takes the lead out of the waiting list; one that can change back does not.
    expect((await row(cases.wroteByEmail.e.id)).reengageAllowed).toBe(false);
    expect((await row(cases.qualified.e.id)).reengageAllowed).toBe(true);
  });

  it('R3: a colleague writing, an answer to an AI email or a bounce rules the lead out, with thread matching off', async () => {
    const o = await tenant({ threadMatchEnabled: false });
    const t = o.tenantId;
    const mail = (data: Record<string, unknown>) =>
      prisma.email.create({ data: { tenantId: t, subject: 's', fromAddress: 'colleague@other.invalid', toAddresses: [], folder: 'INBOX', status: 'RECEIVED', receivedAt: ago(20), ...data } });
    /** A finished lead with one AI email, whose message id is returned. */
    async function emailed() {
      const p = await finished(o);
      const messageId = `<${randomUUID()}@ai.invalid>`;
      const out = await mail({ folder: 'SENT', status: 'SENT', fromAddress: 'sam@ours.invalid', messageId, receivedAt: ago(103), sentAt: ago(103) });
      await prisma.aiRepEvent.create({ data: { tenantId: t, enrollmentId: p.e.id, leadId: p.lead.id, type: 'EMAIL_SENT', summary: 's', emailId: out.id, createdAt: ago(103) } });
      return { ...p, messageId };
    }
    const linked = await finished(o);
    await mail({ leadId: linked.lead.id, bodyText: 'stop' });
    const inReplyTo = await emailed();
    await mail({ threadId: inReplyTo.messageId });
    const references = await emailed();
    await mail({ referenceIds: ['<x@y.invalid>', references.messageId.slice(1, -1)] });
    const bounced = await finished(o);
    await mail({ fromAddress: 'MAILER-DAEMON@mail.invalid', bodyText: `Delivery to ${bounced.lead.email} failed.` });
    // Our own sent email coming back into an inbox is not a reply.
    const copy = await emailed();
    await mail({ fromAddress: 'sam@ours.invalid', messageId: copy.messageId, threadId: copy.messageId, leadId: copy.lead.id });
    const quiet = await emailed();

    await reengage.sweepReengagement(new Date());
    expect([await started(linked), await started(inReplyTo), await started(references), await started(bounced)]).toEqual([false, false, false, false]);
    expect([await started(copy), await started(quiet)]).toEqual([true, true]);
  });

  it('R3: nothing starts while the AI is off or paused, the knowledge is not ready, or the plan starts with a call', async () => {
    const o = await tenant();
    const p = await finished(o);
    for (const change of [{ enabled: false }, { paused: true }, { knowledge: {} }, { plan: [{ channel: 'CALL', day: 0 }, { channel: 'EMAIL', day: 2 }], callsEnabled: true }]) {
      await set(o, change);
      await reengage.sweepReengagement(later(1.5));
      expect(await started(p)).toBe(false);
      await set(o, { enabled: true, paused: false, knowledge: KNOWLEDGE, plan: null as never, callsEnabled: false }).catch(async () =>
        prisma.$executeRaw`UPDATE "AiRepSettings" SET plan = NULL, enabled = true, paused = false, "callsEnabled" = false WHERE "tenantId" = ${o.tenantId}`,
      );
    }
    await reengage.sweepReengagement(new Date());
    expect(await started(p)).toBe(true);
  });

  it('R3 and R11: an opt-out list that cannot be read starts and sends nothing', async () => {
    const o = await tenant();
    const p = await finished(o);
    const spy = jest.spyOn(prisma.emailSuppression, 'findUnique').mockRejectedValue(new Error('test: cannot read'));
    await reengage.sweepReengagement(new Date());
    expect(await started(p)).toBe(false);
    spy.mockRestore();
    await reengage.sweepReengagement(later(0.1));
    expect(await started(p)).toBe(true);
    const broken = jest.spyOn(prisma.emailSuppression, 'findUnique').mockRejectedValue(new Error('test: cannot read'));
    expect((await run(p.e.id)).outcome).toBe('error');
    broken.mockRestore();
    expect(sent).toHaveLength(0);
  });

  it('R4: a run that ended before the switch, or with the old promise, is never allowed back', async () => {
    const o = await tenant();
    const settings = { reengageEnabled: true };
    const ask = async (emails: Array<Record<string, unknown>>, over: Record<string, unknown> = {}, cfg = settings) => {
      const p = await finished(o, 0, {}, { status: 'ACTIVE', endedAt: null, reengageAllowed: false, startedAt: ago(10), ...over });
      let at = 9;
      for (const metadata of emails) await event(o, p, 'EMAIL_SENT', metadata, ago(at--));
      return reengage.reengageAllowedAfterRun(await row(p.e.id), cfg);
    };
    const no = { stopPromise: false };
    expect(await ask([no, no])).toBe(true);
    expect(await ask([no, { stopPromise: true }])).toBe(false);
    expect(await ask([{ stopPromise: true }, no])).toBe(false);
    expect(await ask([no, { step: 2 }])).toBe(false); // sent before this was built: a missing value counts as promised
    expect(await ask([{ step: 1 }, no])).toBe(false);
    expect(await ask([])).toBe(false);
    expect(await ask([no, no], {}, { reengageEnabled: false })).toBe(false);
    expect(await ask([no, no], { reengagedAt: ago(40) })).toBe(false);
    // The old promise in an earlier run does not count against this run's answer.
    const p = await finished(o, 0, {}, { status: 'ACTIVE', endedAt: null, startedAt: ago(10) });
    await event(o, p, 'EMAIL_SENT', { stopPromise: true }, ago(200));
    await event(o, p, 'EMAIL_SENT', no, ago(2));
    expect(await reengage.reengageAllowedAfterRun(await row(p.e.id), settings)).toBe(true);
    // A run that ended while the switch was off stays where it is after it is turned on.
    await set(o, { reengageEnabled: false });
    const early = await firstRun(o);
    await set(o, { reengageEnabled: true });
    await reengage.sweepReengagement(later(200));
    expect(await started(early)).toBe(false);
  });

  it('R5 and R12: once per lead, and a lead added by hand gets the normal opening and is never restarted', async () => {
    const o = await tenant();
    const p = await firstRun(o);
    await reengage.sweepReengagement(later(61));
    for (const outcome of ['sent', 'sent', 'completed']) expect((await run(p.e.id)).outcome).toBe(outcome);
    // The last email of the second run keeps the promise.
    expect(requests.at(-1).instruction).toContain('I will not keep emailing');
    expect((await row(p.e.id)).reengageAllowed).toBe(false);
    await reengage.sweepReengagement(later(200));
    expect(await enrolledEvents(o)).toBe(2);

    requests.length = 0;
    const again = await firstRun(o, p.lead);
    expect(requests[0].instruction).toContain('Write a first outreach email');
    expect(requests[1].instruction).toContain('I will not keep emailing');
    expect(reengage.isReengagedRun(again.e)).toBe(false);
    expect(again.e.reengageAllowed).toBe(false);
  });

  it('R6: at most 20 a day per business, oldest first, and a second business gets its turn', async () => {
    const a = await tenant();
    const b = await tenant();
    const many = [];
    for (let i = 0; i < 25; i++) many.push(await finished(a, 100 + i));
    const few = [await finished(b), await finished(b), await finished(b)];
    await reengage.sweepReengagement(new Date());
    const count = async (list: Array<{ e: { id: string } }>) => (await Promise.all(list.map(started))).filter(Boolean).length;
    expect(await count(many)).toBe(20);
    expect(await count(few)).toBe(3);
    expect(await count(many.slice(0, 5))).toBe(0); // the 5 newest wait
    const order = await prisma.aiRepEnrollment.findMany({ where: { tenantId: { in: [a.tenantId, b.tenantId] }, reengagedAt: { not: null } }, orderBy: { reengagedAt: 'asc' }, select: { tenantId: true } });
    expect(order.slice(0, 6).filter((r: any) => r.tenantId === b.tenantId)).toHaveLength(3);
    await reengage.sweepReengagement(new Date());
    expect(await count(many)).toBe(20);
    await reengage.sweepReengagement(later(1));
    expect(await count(many)).toBe(25);
  });

  it('R7: two workers at once start a lead once', async () => {
    const o = await tenant();
    const p = await finished(o);
    await Promise.all([reengage.sweepReengagement(new Date()), reengage.sweepReengagement(new Date())]);
    expect(await started(p)).toBe(true);
    expect(await enrolledEvents(o)).toBe(1);
    expect((await prisma.aiRepEvent.findFirst({ where: { tenantId: o.tenantId, type: 'ENROLLED' } })).metadata.reengaged).toBe(true);
  });

  it('R8 and R11: approve first: a draft waits; after an opt-out the approval is refused and nothing is sent', async () => {
    const o = await tenant({ mode: 'APPROVE_FIRST' });
    const p = await finished(o, 100, { phone: '+14165550150' });
    await reengage.sweepReengagement(new Date());
    expect((await run(p.e.id)).outcome).toBe('draft_ready');
    expect((await row(p.e.id)).status).toBe('PENDING_APPROVAL');
    expect(sent).toHaveLength(0);
    await prisma.aiRepSuppression.create({ data: { tenantId: o.tenantId, channel: 'SMS', value: '+14165550150', reason: 'OPT_OUT' } });
    await expect(aiRepService.approve(o.tenantId, p.e.id, undefined, { userId: o.userId })).rejects.toThrow(/opted out of text messages/);
    expect(sent).toHaveLength(0);
  });

  it('R11: an opt-out between the start and the first email stops the run', async () => {
    const o = await tenant();
    const p = await finished(o, 100, { phone: '+14165550151' });
    await reengage.sweepReengagement(new Date());
    await prisma.aiRepSuppression.create({ data: { tenantId: o.tenantId, channel: 'WHATSAPP', value: '+14165550151', reason: 'OPT_OUT' } });
    expect((await run(p.e.id)).outcome).toBe('blocked');
    expect((await row(p.e.id)).status).toBe('STOPPED');
    expect([requests.length, sent.length]).toEqual([0, 0]);
  });

  it('R9: switched off mid-way: the running lead goes on, no new one starts', async () => {
    const o = await tenant();
    const p = await finished(o);
    await reengage.sweepReengagement(new Date());
    const waiting = await finished(o);
    await set(o, { reengageEnabled: false });
    expect((await run(p.e.id)).outcome).toBe('sent');
    await reengage.sweepReengagement(later(1));
    expect(await started(waiting)).toBe(false);
  });

  it('R10 and R13: the new opening, not the normal or test one; a repeated subject is rewritten once', async () => {
    const o = await tenant();
    await saveIntroTest(o.tenantId, o.userId, { enabled: true, a: 'Open with their busiest season.', b: 'Open with a customer story.' });
    const p = await finished(o);
    await event(o, p, 'EMAIL_SENT', { step: 1, subject: 'A quick question' });
    await reengage.sweepReengagement(new Date());
    subjects = ['Re: A quick question!', 'Something new'];
    expect((await run(p.e.id)).outcome).toBe('sent');
    expect(requests).toHaveLength(2);
    expect(requests[0].instruction).toContain('Take a new angle');
    expect(requests[0].instruction).toContain('Under 80 words');
    expect(requests[0].instruction).not.toContain('Write a first outreach email');
    expect(requests[0].instruction).not.toContain('intro_approach');
    expect(requests[1].instruction).toContain('<used_subjects>A quick question</used_subjects>');
    expect(sent.map((m) => m.subject)).toEqual(['Something new']);
    expect((await row(p.e.id)).introVariant).toBeNull();
    const email = await prisma.aiRepEvent.findFirst({ where: { tenantId: o.tenantId, type: 'EMAIL_SENT', createdAt: { gte: ago(1) } } });
    expect(email.metadata.introVariant).toBeUndefined();
  });

  it('R10: still repeated after the rewrite: a person gets the draft and nothing is sent', async () => {
    const o = await tenant();
    const p = await finished(o);
    await event(o, p, 'EMAIL_SENT', { step: 1, subject: 'A quick question' });
    await reengage.sweepReengagement(new Date());
    subjects = ['A quick question', 'RE: a quick question'];
    expect((await run(p.e.id)).outcome).toBe('waiting');
    const after = await row(p.e.id);
    expect([after.status, after.pendingDraft.subject, sent.length, requests.length]).toEqual(['WAITING_HUMAN', 'RE: a quick question', 0, 2]);
  });

  it('R14: a re-engaged lead counts as contacted only after something is sent; the report matches a hand count', async () => {
    const o = await tenant();
    const other = await tenant({ reengageEnabled: false });
    const range = { from: ago(1).toISOString().slice(0, 10), to: later(1).toISOString().slice(0, 10) };
    const people = [await finished(o), await finished(o), await finished(o), await finished(o)];
    for (const p of people) {
      // The first run was contacted and had an away message.
      await event(o, p, 'EMAIL_SENT', { step: 1 }, ago(104));
      await event(o, p, 'REPLY_RECEIVED', { category: 'out_of_office' }, ago(103));
    }
    await reengage.sweepReengagement(new Date());
    const waiting = await finished(o, 10);
    let report = await getResults(o.tenantId, range);
    expect(report.funnel.stages.slice(0, 3).map((s: any) => s.count)).toEqual([4, 0, 0]);
    expect(report.reengage).toEqual({ enabled: true, reengaged: 4, firstEmails: 0, replied: 0, interested: 0, meetings: 0, waiting: 1 });

    for (const p of people.slice(0, 3)) expect((await run(p.e.id)).outcome).toBe('sent');
    const now = () => new Date();
    await event(o, people[0], 'REPLY_RECEIVED', { category: 'question' }, now());
    await event(o, people[1], 'REPLY_RECEIVED', { category: 'interested' }, now());
    await prisma.aiRepMeeting.create({
      data: { tenantId: o.tenantId, ownerUserId: o.userId, leadId: people[2].lead.id, enrollmentId: people[2].e.id, startsAt: later(2), endsAt: later(2.02), source: 'LINK', guestName: 'R', manageToken: randomUUID() },
    });
    report = await getResults(o.tenantId, range);
    expect(report.reengage).toEqual({ enabled: true, reengaged: 4, firstEmails: 3, replied: 3, interested: 2, meetings: 1, waiting: 1 });
    expect(await started(waiting)).toBe(false);
    expect((await getResults(other.tenantId, range)).reengage).toEqual({ enabled: false, reengaged: 0, firstEmails: 0, replied: 0, interested: 0, meetings: 0, waiting: 0 });

    // A later run by hand is not counted as part of the re-engaged one.
    await prisma.aiRepEnrollment.update({ where: { id: people[3].e.id }, data: { status: 'STOPPED' } });
    await aiRepService.enroll(o.tenantId, [people[3].lead.id], { userId: o.userId });
    expect((await run(people[3].e.id)).outcome).toBe('sent');
    expect((await getResults(o.tenantId, range)).reengage).toMatchObject({ reengaged: 4, firstEmails: 3 });
  });

  it('a lead not started within 90 days of falling due is dropped', async () => {
    const o = await tenant();
    const old = await finished(o, 151);
    const inside = await finished(o, 149);
    await reengage.sweepReengagement(new Date());
    expect([await started(old), await started(inside)]).toEqual([false, true]);
    expect((await row(old.e.id)).reengageAllowed).toBe(false);
  });

  it('a "no" a person logged, a number that may be opted out, and another record with the number all count', async () => {
    const o = await tenant();
    const logged = await finished(o);
    await prisma.salesCall.create({ data: { tenantId: o.tenantId, leadId: logged.lead.id, direction: 'Outbound', outcome: 'Not Interested', createdAt: ago(100.5) } });
    const local = await finished(o, 100, { phone: '555-0190 ext 2' });
    await prisma.aiRepSuppression.create({ data: { tenantId: o.tenantId, channel: 'PHONE', value: '+14165550190', reason: 'DO_NOT_CALL' } });
    const byPhone = await finished(o, 100, { phone: '+14165550191' });
    await newLead(o, { mobileNo: '(416) 555-0191', country: 'Canada', doNotContact: true });
    const plain = await finished(o, 100, { phone: '555-0192' });
    await reengage.sweepReengagement(new Date());
    expect([await started(logged), await started(local), await started(byPhone), await started(plain)]).toEqual([false, false, false, true]);
  });

  it("the run's own emails, stored as sent mail, do not stop it; a person writing does", async () => {
    const { emailsService } = require('../../src/modules/emails/emails.service');
    const o = await tenant({ emailSteps: 3, stepGapDays: [0, 2, 3] });
    const p = await finished(o);
    await reengage.sweepReengagement(new Date());
    const store = async (_t: string, _u: string, mail: any) => {
      sent.push(mail);
      return prisma.email.create({
        data: { tenantId: o.tenantId, leadId: p.lead.id, subject: 's', fromAddress: 'me@ai.invalid', toAddresses: [{ email: p.lead.email }], folder: 'SENT', status: 'SENT', sentAt: new Date(), messageId: `<${randomUUID()}@ai.invalid>` },
      });
    };
    emailsService.sendEmail.mockImplementationOnce(store).mockImplementationOnce(store);
    expect((await run(p.e.id)).outcome).toBe('sent');
    expect((await run(p.e.id)).outcome).toBe('sent');
    await prisma.email.create({ data: { tenantId: o.tenantId, subject: 'by hand', fromAddress: 'rep@ai.invalid', toAddresses: [{ email: p.lead.email }], folder: 'SENT', status: 'SENT', sentAt: new Date() } });
    expect((await run(p.e.id)).outcome).toBe('blocked');
    expect(sent).toHaveLength(2);
    expect((await row(p.e.id)).status).toBe('STOPPED');
    expect(await prisma.notification.count({ where: { tenantId: o.tenantId, title: { startsWith: 'AI Sales Rep stopped writing' } } })).toBe(1);
  });
});
