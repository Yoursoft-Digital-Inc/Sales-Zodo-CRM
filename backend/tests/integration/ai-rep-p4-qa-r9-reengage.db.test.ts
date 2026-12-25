/**
 * QA 2 round 9: D5 re-engagement. Expected values come from the D5 rules: a lead that should not get an email does not
 * get one. Real database, real sweep, enroll, engine and writer. The model, the mail service, the thinking step and the
 * send guard are stubbed, so nothing leaves the machine. Runs only when AI_REP_QA_DATABASE_URL equals DATABASE_URL.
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
let duringWrite: null | (() => Promise<unknown>) = null;
jest.mock('../../src/modules/sales-ai/write-email.service', () => ({
  writeEmailService: {
    write: jest.fn(async (_t: string, _u: string, _x: unknown, input: any) => {
      requests.push(input);
      if (duringWrite) await duringWrite();
      return { subject: `Subject ${requests.length}`, bodyText: 'Body', bodyHtml: '<p>Body</p>' };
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

d('AI Sales Rep re-engagement, QA 2 round 9', () => {
  jest.setTimeout(180_000);
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { prisma } = require('../../src/config/database');
  const reengage = require('../../src/modules/ai-rep/ai-rep.reengage');
  const { aiRepService } = require('../../src/modules/ai-rep/ai-rep.service');
  const { processEnrollment } = require('../../src/modules/ai-rep/ai-rep.engine');
  const guard = require('../../src/modules/ai-rep/ai-rep.guard');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const owners: SeededOwner[] = [];
  const KNOWLEDGE = { pitch: 'We build CRMs', callToAction: 'a 15 minute call', products: [{ name: 'Zodo CRM', description: 'a CRM' }] };
  const later = (days: number) => new Date(Date.now() + days * DAY);
  const ago = (days: number) => new Date(Date.now() - days * DAY);

  beforeEach(async () => {
    requests.length = 0;
    sent.length = 0;
    duringWrite = null;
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

  async function tenant(settings: Record<string, unknown> = {}, timezone = 'America/Toronto') {
    const o = await seedOwner(prisma, { timezone });
    owners.push(o);
    await prisma.aiRepSettings.create({
      data: { tenantId: o.tenantId, enabled: true, mode: 'AUTOPILOT', knowledge: KNOWLEDGE, emailSteps: 2, stepGapDays: [0, 3], reengageEnabled: true, ...settings },
    });
    return o;
  }
  const set = (o: SeededOwner, data: Record<string, unknown>) => prisma.aiRepSettings.update({ where: { tenantId: o.tenantId }, data });
  const address = () => `r9-${randomUUID().slice(0, 8)}@reengage-qa.invalid`;
  const newLead = (o: SeededOwner, data: Record<string, unknown> = {}) =>
    prisma.lead.create({ data: { tenantId: o.tenantId, firstName: 'R', lastName: 'Lead', email: address(), status: 'NO_RESPONSE', assignedToId: o.employeeId, ...data } });
  async function finished(o: SeededOwner, days = 100, lead: Record<string, unknown> = {}, row: Record<string, unknown> = {}) {
    const l = await newLead(o, lead);
    const e = await prisma.aiRepEnrollment.create({
      data: { tenantId: o.tenantId, leadId: l.id, ownerUserId: o.userId, status: 'COMPLETED', outcome: 'NO_RESPONSE', step: 2, startedAt: ago(days + 5), endedAt: ago(days), reengageAllowed: true, ...row },
    });
    return { lead: l, e };
  }
  const row = (id: string) => prisma.aiRepEnrollment.findUnique({ where: { id } });
  const started = async (p: { e: { id: string } }) => Boolean((await row(p.e.id)).reengagedAt);
  const run = async (id: string, now = new Date()) => {
    await prisma.aiRepEnrollment.update({ where: { id }, data: { nextActionAt: ago(1) } });
    return processEnrollment(id, now);
  };
  const sweep = (at = new Date()) => reengage.sweepReengagement(at);
  const mail = (o: SeededOwner, data: Record<string, unknown>) =>
    prisma.email.create({ data: { tenantId: o.tenantId, subject: 's', fromAddress: 'someone@other.invalid', toAddresses: [], folder: 'INBOX', status: 'RECEIVED', receivedAt: ago(20), ...data } });
  const event = (o: SeededOwner, p: { lead: any; e: any }, type: string, metadata: Record<string, unknown> = {}, createdAt: Date = ago(101), extra: Record<string, unknown> = {}) =>
    prisma.aiRepEvent.create({ data: { tenantId: o.tenantId, enrollmentId: p.e.id, leadId: p.lead.id, type, summary: 's', metadata, createdAt, ...extra } });
  const meetingRow = (o: SeededOwner, leadId: string, data: Record<string, unknown>) =>
    prisma.aiRepMeeting.create({ data: { tenantId: o.tenantId, ownerUserId: o.userId, leadId, source: 'LINK', guestName: 'R', manageToken: randomUUID(), ...data } });

  // ------------------------------------------------------------ things that already hold

  it('OK-1: a number opt-out is found however the lead record writes the number', async () => {
    const o = await tenant();
    const forms: Array<[string, Record<string, unknown>]> = [
      ['+1 (416) 555-0161', { phone: '+1 (416) 555-0161' }],
      ['001 416 555 0162', { phone: '001 416 555 0162' }],
      ['416.555.0163 Canada', { phone: '416.555.0163', country: 'Canada' }],
      ['(416) 555-0164 ext 7', { mobileNo: '(416) 555-0164 ext 7', country: 'Canada' }],
      ['1-416-555-0165 USA', { phone: '1-416-555-0165', country: 'USA' }],
    ];
    const rows: Array<{ e: { id: string } }> = [];
    let n = 61;
    for (const [, data] of forms) {
      rows.push(await finished(o, 100, data));
      await prisma.aiRepSuppression.create({ data: { tenantId: o.tenantId, channel: 'PHONE', value: `+141655501${n++}`, reason: 'DO_NOT_CALL' } });
    }
    await sweep();
    expect(await Promise.all(rows.map(started))).toEqual([false, false, false, false, false]);
  });

  it('OK-2: underscores and capitals in the address: own mail, a colleague, and a bounce are all seen', async () => {
    const o = await tenant();
    const own = await finished(o, 100, { email: `John_Smith_${randomUUID().slice(0, 6)}@Reengage-QA.invalid` });
    await mail(o, { fromAddress: own.lead.email.toLowerCase(), folder: 'SPAM' });
    const bounce = await finished(o, 100, { email: `jane_doe_${randomUUID().slice(0, 6)}@reengage-qa.invalid` });
    await mail(o, { fromAddress: 'MAILER-DAEMON@mail.invalid', bodyText: `Delivery to <${bounce.lead.email.toUpperCase()}> failed.` });
    const bounceSubject = await finished(o, 100, { email: `a_b_${randomUUID().slice(0, 6)}@reengage-qa.invalid` });
    await mail(o, { fromAddress: 'postmaster@mail.invalid', subject: `Undeliverable: ${bounceSubject.lead.email}`, folder: 'TRASH' });
    // A different address that only looks alike must not rule a lead out.
    const lookalike = await finished(o, 100, { email: `x_y${randomUUID().slice(0, 6)}@reengage-qa.invalid` });
    await mail(o, { fromAddress: lookalike.lead.email.replace('_', 'z') });
    await sweep();
    expect([await started(own), await started(bounce), await started(bounceSubject), await started(lookalike)]).toEqual([false, false, false, true]);
  });

  it('OK-3: each check that cannot be read starts nothing', async () => {
    const o = await tenant();
    const p = await finished(o, 100, { phone: '+14165550170' });
    const spies: Array<[any, string]> = [
      [prisma.aiRepSuppression, 'findFirst'],
      [prisma.aiRepEvent, 'findFirst'],
      [prisma.aiRepEvent, 'findMany'],
      [prisma.email, 'findFirst'],
      [prisma.aiRepMessage, 'findFirst'],
      [prisma.communicationLog, 'findFirst'],
      [prisma.aiRepMeeting, 'findFirst'],
      [prisma.calendarEvent, 'findFirst'],
      [prisma.salesCall, 'findFirst'],
      [prisma, '$queryRaw'],
    ];
    let at = 0;
    for (const [model, method] of spies) {
      const spy = jest.spyOn(model, method as never).mockRejectedValue(new Error('test: cannot read') as never);
      try {
        await sweep(later((at += 0.1)));
      } finally {
        spy.mockRestore();
      }
      expect([method, await started(p)]).toEqual([method, false]);
    }
    await sweep(later(at + 0.1));
    expect(await started(p)).toBe(true);
  });

  it('OK-4: two workers, 25 due: exactly 20 start, each once', async () => {
    const o = await tenant();
    const other = await tenant();
    for (let i = 0; i < 25; i++) await finished(o, 100 + i);
    for (let i = 0; i < 3; i++) await finished(other);
    await Promise.all([sweep(), sweep(), sweep()]);
    const count = (t: string) => prisma.aiRepEvent.count({ where: { tenantId: t, type: 'ENROLLED' } });
    expect([await count(o.tenantId), await count(other.tenantId)]).toEqual([20, 3]);
  });

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata', 'America/St_Johns'])(
    'OK-5 %s: the 20 a day is counted on the business day, not the UTC day',
    async (zone) => {
      const o = await tenant({}, zone);
      const dayStart = guard.startOfLocalDayIn(new Date(), zone).getTime();
      const before: string[] = [];
      for (let i = 0; i < 20; i++) before.push((await finished(o, 100, {}, { reengagedAt: new Date(dayStart - 1000), reengageAllowed: false })).e.id);
      for (let i = 0; i < 19; i++) await finished(o, 100, {}, { reengagedAt: new Date(dayStart + 1), reengageAllowed: false });
      const due = [await finished(o), await finished(o), await finished(o)];
      await sweep();
      expect((await Promise.all(due.map(started))).filter(Boolean)).toHaveLength(1);
    },
  );

  it('OK-6: switched off or paused part-way through a sweep: no further lead starts', async () => {
    for (const change of [{ reengageEnabled: false }, { paused: true }]) {
      const o = await tenant();
      for (let i = 0; i < 4; i++) await finished(o);
      const real = aiRepService.enroll;
      const spy = jest.spyOn(aiRepService, 'enroll').mockImplementation(async (...args: any[]) => {
        const result = await real(...args);
        await set(o, change);
        return result;
      });
      try {
        await sweep();
      } finally {
        spy.mockRestore();
      }
      expect(await prisma.aiRepEvent.count({ where: { tenantId: o.tenantId, type: 'ENROLLED' } })).toBe(1);
      await set(o, { reengageEnabled: false, paused: false });
    }
  });

  it('OK-7: with the switch off and on, an ordinary run is written and sent the same, except the last note', async () => {
    const seen: Array<{ instructions: string[]; facts: string[]; bodies: string[]; subjects: string[] }> = [];
    for (const reengageEnabled of [false, true]) {
      requests.length = 0;
      sent.length = 0;
      const o = await tenant({ reengageEnabled, emailSteps: 3, stepGapDays: [0, 2, 3] });
      const lead = await newLead(o, { status: 'NEW', email: 'same@reengage-qa.invalid' });
      const [r] = await aiRepService.enroll(o.tenantId, [lead.id], { userId: o.userId });
      for (let i = 0; i < 4; i++) await run(r.enrollmentId);
      seen.push({
        instructions: requests.map((x) => x.instruction),
        facts: requests.map((x) => x.knowledgeFacts),
        bodies: sent.map((m) => String(m.bodyText ?? m.body ?? '').replace(/https?:\S+/g, 'URL')),
        subjects: sent.map((m) => m.subject),
      });
    }
    const [off, on] = seen;
    expect(off.instructions).toHaveLength(3);
    expect(on.instructions.slice(0, 2)).toEqual(off.instructions.slice(0, 2));
    expect([on.facts, on.bodies, on.subjects]).toEqual([off.facts, off.bodies, off.subjects]);
    expect(off.instructions[2]).toContain('I will not keep emailing');
    expect(on.instructions[2]).not.toContain('I will not keep emailing');
  });

  // ------------------------------------------------------------ findings

  // A booking moves the lead to QUALIFIED (booking.service afterBooked), so the lead is only "put off" for it. When a
  // person later moves the status back (a no-show, a cancellation), the booking must still count as heard from the lead.
  it.each([
    ['a: and the meeting was held', 'BOOKED'],
    ['b: and then cancelled', 'CANCELLED'],
  ])('BUG-1%s: a lead that booked from the link after the run ended is not written to again', async (_name, status) => {
    const o = await tenant();
    const p = await finished(o, 100, { status: 'QUALIFIED' });
    await meetingRow(o, p.lead.id, { enrollmentId: p.e.id, status, startsAt: ago(70), endsAt: ago(69.98), createdAt: ago(75) });
    await event(o, p, 'MEETING_BOOKED', { source: 'LINK' }, ago(75));
    await sweep();
    expect(await started(p)).toBe(false);
    await prisma.lead.update({ where: { id: p.lead.id }, data: { status: 'CONTACTED' } });
    await sweep(later(1.1));
    expect(await started(p)).toBe(false);
  });

  it.each(['CALL', 'MEETING'])('BUG-2 %s in the calendar: the day after it is held, the quiet period has not passed', async (eventType) => {
    const o = await tenant();
    const p = await finished(o, 100);
    await prisma.calendarEvent.create({ data: { tenantId: o.tenantId, leadId: p.lead.id, title: 'Talk', eventType, startTime: later(1), endTime: later(1.02) } });
    await sweep();
    expect(await started(p)).toBe(false); // upcoming: put off
    await sweep(later(2.1));
    expect(await started(p)).toBe(false); // two days after the talk
  });

  it('BUG-3: two records with one address: the person gets one re-engagement, not two', async () => {
    const o = await tenant();
    const email = address();
    const a = await finished(o, 100, { email });
    const b = await finished(o, 101, { email });
    await sweep();
    expect([await started(a), await started(b)].filter(Boolean)).toHaveLength(1);
  });

  it('BUG-4a: another record with the same address is marked do not contact', async () => {
    const o = await tenant();
    const p = await finished(o);
    await newLead(o, { email: p.lead.email.toUpperCase(), doNotContact: true, status: 'LOST' });
    await sweep();
    expect(await started(p)).toBe(false);
  });

  it('BUG-4b: another record with the same address said it is not interested', async () => {
    const o = await tenant();
    const p = await finished(o, 100);
    const twin = await finished(o, 110, { email: p.lead.email, status: 'LOST' }, { outcome: 'NOT_INTERESTED', reengageAllowed: false });
    await event(o, twin, 'REPLY_RECEIVED', { category: 'not_interested' }, ago(108));
    await sweep();
    expect(await started(p)).toBe(false);
  });

  it('BUG-4c: another record with the same address is being worked by the AI now', async () => {
    const o = await tenant();
    const p = await finished(o, 100);
    await finished(o, 3, { email: p.lead.email, status: 'CONTACTED' }, { status: 'ACTIVE', outcome: null, endedAt: null, reengageAllowed: false, nextActionAt: later(2) });
    await sweep();
    expect(await started(p)).toBe(false);
  });

  it('BUG-5: the owner was deactivated after the run: the AI does not start writing from that mailbox', async () => {
    const o = await tenant();
    const p = await finished(o);
    // What removing an employee does (employees.service delete).
    await prisma.employee.update({ where: { id: o.employeeId }, data: { isActive: false, employmentStatus: 'inactive' } });
    await prisma.user.update({ where: { id: o.userId }, data: { status: 'INACTIVE' } });
    await sweep();
    expect(await started(p)).toBe(false);
  });

  /** A re-engaged lead whose first email waits for approval. */
  async function draftWaiting(phone?: string) {
    const o = await tenant({ mode: 'APPROVE_FIRST' });
    const p = await finished(o, 100, phone ? { phone } : {});
    await sweep();
    expect((await run(p.e.id)).outcome).toBe('draft_ready');
    return { o, p, approve: () => aiRepService.approve(o.tenantId, p.e.id, undefined, { userId: o.userId }).catch(() => undefined) };
  }

  it('BUG-6a: approve first: a person has since put a meeting in the calendar, so the old draft must not go out', async () => {
    const { o, p, approve } = await draftWaiting();
    await prisma.calendarEvent.create({ data: { tenantId: o.tenantId, leadId: p.lead.id, title: 'Visit', eventType: 'MEETING', startTime: later(2), endTime: later(2.1) } });
    await approve();
    expect(sent).toHaveLength(0);
  });

  it('BUG-6b: approve first: a person has since marked the lead qualified', async () => {
    const { p, approve } = await draftWaiting();
    await prisma.lead.update({ where: { id: p.lead.id }, data: { status: 'QUALIFIED' } });
    await approve();
    expect(sent).toHaveLength(0);
  });

  it("BUG-6c: approve first: a colleague's \"stop\" arrived while the draft waited (thread matching off)", async () => {
    const { o, p, approve } = await draftWaiting();
    await mail(o, { leadId: p.lead.id, bodyText: 'stop', receivedAt: new Date() });
    await run(p.e.id);
    await approve();
    expect(sent).toHaveLength(0);
  });

  it('BUG-6d: a meeting booked in the calendar between the start and the first send', async () => {
    const o = await tenant();
    const p = await finished(o);
    await sweep();
    await prisma.calendarEvent.create({ data: { tenantId: o.tenantId, leadId: p.lead.id, title: 'Visit', eventType: 'MEETING', startTime: later(3), endTime: later(3.1) } });
    await run(p.e.id);
    expect(sent).toHaveLength(0);
  });

  it('BUG-7: an opt-out by text that lands while the email is being written', async () => {
    const o = await tenant();
    const p = await finished(o, 100, { phone: '+14165550180' });
    await sweep();
    duringWrite = () => prisma.aiRepSuppression.create({ data: { tenantId: o.tenantId, channel: 'SMS', value: '+14165550180', reason: 'OPT_OUT' } });
    await run(p.e.id);
    expect(requests.length).toBeGreaterThan(0);
    expect(sent).toHaveLength(0);
  });

  it('BUG-8: a draft from before this build, with the old promise, is not recorded as promising nothing', async () => {
    const o = await tenant();
    const lead = await newLead(o, { status: 'CONTACTED' });
    const e = await prisma.aiRepEnrollment.create({
      data: {
        tenantId: o.tenantId, leadId: lead.id, ownerUserId: o.userId, status: 'WAITING_HUMAN', step: 1, startedAt: ago(5),
        pendingDraft: { kind: 'STEP', subject: 'Last note', bodyText: 'I will not keep emailing after this.' },
      },
    });
    await aiRepService.approve(o.tenantId, e.id, undefined, { userId: o.userId });
    const logged = await prisma.aiRepEvent.findFirst({ where: { enrollmentId: e.id, type: 'EMAIL_SENT' } });
    expect(logged.metadata.stopPromise).not.toBe(false);
  });
});
