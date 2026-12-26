// Phase 4 D3: reply matching by thread. The References header kept by the mailbox poller, and findNewReplies with
// byThread: a reply from another address that answers an AI email to this lead is found; the owner's own mail, bounces
// and everything with the switch off are not. Every query carries the tenant.
const emailFindMany = jest.fn();
const eventFindMany = jest.fn();
const employeeFindMany = jest.fn();
const userFindMany = jest.fn();
const accountFindMany = jest.fn();
const leadFindMany = jest.fn();
const enrollmentFindMany = jest.fn();

jest.mock('../../src/config/database', () => ({
  prisma: {
    email: { findMany: (...a: unknown[]) => emailFindMany(...a) },
    aiRepEvent: { findMany: (...a: unknown[]) => eventFindMany(...a) },
    employee: { findMany: (...a: unknown[]) => employeeFindMany(...a) },
    user: { findMany: (...a: unknown[]) => userFindMany(...a) },
    mailAccount: { findMany: (...a: unknown[]) => accountFindMany(...a) },
    lead: { findMany: (...a: unknown[]) => leadFindMany(...a) },
    aiRepEnrollment: { findMany: (...a: unknown[]) => enrollmentFindMany(...a) },
  },
}));
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-agent/agent-config', () => ({ agentConfig: { model: 'test-model', bulkModel: 'test-bulk' } }));
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({ openai: () => ({}), countTokens: jest.fn() }));
jest.mock('../../src/modules/notifications/notifications.service', () => ({ notificationsService: { create: jest.fn() } }));

import { findNewReplies, isMailSystemAddress } from '../../src/modules/ai-rep/ai-rep.replies';
import { nextReplyBatch } from '../../src/modules/ai-rep/ai-rep.reply-batch';
import { referenceIdsOf } from '../../src/common/services/imap.service';

const started = new Date('2026-12-01T00:00:00Z');
const enrollment = { id: 'enr-1', tenantId: 't1', startedAt: started, lastInboundAt: null };
const row = (id: string, fromAddress: string, at: string) => ({ id, subject: `s ${id}`, bodyText: `b ${id}`, receivedAt: new Date(at), createdAt: new Date(at), fromAddress });

beforeEach(() => {
  for (const m of [emailFindMany, eventFindMany, employeeFindMany, userFindMany, accountFindMany, leadFindMany, enrollmentFindMany]) m.mockReset();
  leadFindMany.mockResolvedValue([]);
  enrollmentFindMany.mockResolvedValue([]);
  employeeFindMany.mockResolvedValue([]);
  userFindMany.mockResolvedValue([]);
  accountFindMany.mockResolvedValue([]);
});

describe('referenceIdsOf (what the mailbox poller keeps)', () => {
  it('splits a References string into ids, drops repeats and blanks', () => {
    expect(referenceIdsOf('<a@x>  <b@x>\r\n <a@x>')).toEqual(['<a@x>', '<b@x>']);
  });
  it('takes a list too and ignores anything that is not text', () => {
    expect(referenceIdsOf(['<a@x>', 7, '<c@x> <d@x>'])).toEqual(['<a@x>', '<c@x>', '<d@x>']);
    expect(referenceIdsOf(undefined)).toEqual([]);
    expect(referenceIdsOf({})).toEqual([]);
  });
  it('keeps the first id and the 49 newest of a long thread, and drops absurdly long ids', () => {
    const ids = Array.from({ length: 80 }, (_, i) => `<m${i}@x>`);
    const kept = referenceIdsOf(ids.join(' ') + ' <' + 'z'.repeat(1200) + '>');
    expect(kept).toHaveLength(50);
    expect(kept[0]).toBe('<m0@x>');
    expect(kept[1]).toBe('<m31@x>');
    expect(kept[49]).toBe('<m79@x>');
  });
});

describe('findNewReplies by thread', () => {
  function sentEmails() {
    eventFindMany.mockResolvedValueOnce([{ emailId: 'sent-1' }, { emailId: 'sent-2' }]);
  }

  it('off (the default): only the lead address is read, nothing about threads', async () => {
    emailFindMany.mockResolvedValueOnce([row('r1', 'lead@acme.com', '2026-12-03T00:00:00Z')]);
    const found = await findNewReplies(enrollment, { email: 'lead@acme.com' });
    expect(found.map((f) => [f.id, f.matchedBy])).toEqual([['r1', 'ADDRESS']]);
    expect(emailFindMany).toHaveBeenCalledTimes(1);
    expect(eventFindMany).not.toHaveBeenCalled();
  });

  it('on: finds a colleague reply by In-Reply-To or References against the AI emails to this lead, in this tenant', async () => {
    emailFindMany
      .mockResolvedValueOnce([row('r1', 'lead@acme.com', '2026-12-03T00:00:00Z')]) // the lead's own reply
      .mockResolvedValueOnce([{ messageId: '<ai-1@zodo.test>', fromAddress: 'owner@zodo.test' }, { messageId: 'ai-2@zodo.test', fromAddress: 'owner@zodo.test' }]) // the AI emails
      .mockResolvedValueOnce([
        row('r1', 'lead@acme.com', '2026-12-03T00:00:00Z'), // already found by address
        row('r2', 'Boss@Acme.com', '2026-12-04T00:00:00Z'),
        row('r3', 'OWNER@zodo.test', '2026-12-04T01:00:00Z'), // the owner's own copy in the thread
        row('r4', 'teammate@zodo.test', '2026-12-04T02:00:00Z'), // another person of this business
      ]);
    sentEmails();
    employeeFindMany.mockResolvedValueOnce([{ user: { email: 'Teammate@zodo.test' } }]);

    const found = await findNewReplies(enrollment, { email: 'lead@acme.com' }, { byThread: true });
    expect(found.map((f) => [f.id, f.matchedBy, f.fromAddress])).toEqual([
      ['r1', 'ADDRESS', 'lead@acme.com'],
      ['r2', 'THREAD', 'Boss@Acme.com'],
    ]);

    // The AI emails of this lead's enrollment (an earlier run too), in this tenant.
    expect(eventFindMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', enrollmentId: 'enr-1', type: { in: ['EMAIL_SENT', 'AUTO_REPLIED', 'MEETING_OFFERED', 'MEETING_BOOKED', 'MEETING_RESCHEDULED', 'MEETING_CANCELLED', 'MEETING_REMINDER'] } });
    expect(eventFindMany.mock.calls[0][0].where).not.toHaveProperty('createdAt');
    expect(emailFindMany.mock.calls[1][0].where).toMatchObject({ tenantId: 't1', id: { in: ['sent-1', 'sent-2'] } });
    // The thread query: tenant, received, not deleted, both header forms of each id.
    const where = emailFindMany.mock.calls[2][0].where;
    expect(where).toMatchObject({ tenantId: 't1', status: 'RECEIVED', deletedAt: null });
    const ids = ['ai-1@zodo.test', '<ai-1@zodo.test>', 'ai-2@zodo.test', '<ai-2@zodo.test>'];
    expect(where.AND[0].OR[0].threadId.in.sort()).toEqual([...ids].sort());
    expect(where.AND[0].OR[1].referenceIds.hasSome.sort()).toEqual([...ids].sort());
    expect(JSON.stringify(where.OR)).toContain('2026-12-01');
    for (const m of [employeeFindMany, userFindMany, accountFindMany]) expect(m.mock.calls[0][0].where.tenantId).toBe('t1');
  });

  it('on: a reply from a connected mailbox address of the business is never taken for the lead', async () => {
    emailFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ messageId: '<ai-1@zodo.test>', fromAddress: 'owner@zodo.test' }])
      .mockResolvedValueOnce([row('r5', 'sales@zodo.test', '2026-12-04T00:00:00Z')]);
    sentEmails();
    accountFindMany.mockResolvedValueOnce([{ address: 'sales@zodo.test' }]);
    expect(await findNewReplies(enrollment, { email: 'lead@acme.com' }, { byThread: true })).toEqual([]);
  });

  it('on: another lead the AI is working (same tenant) keeps its own reply; a lead the AI is not working does not', async () => {
    emailFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ messageId: '<ai-1@zodo.test>', fromAddress: 'owner@zodo.test' }])
      .mockResolvedValueOnce([row('r6', 'Bob@acme.com', '2026-12-04T00:00:00Z'), row('r7', 'carol@acme.com', '2026-12-04T01:00:00Z')]);
    sentEmails();
    leadFindMany.mockResolvedValueOnce([{ id: 'lead-bob', email: 'bob@acme.com' }, { id: 'lead-carol', email: 'carol@acme.com' }]);
    enrollmentFindMany.mockResolvedValueOnce([{ leadId: 'lead-bob' }]);
    const found = await findNewReplies(enrollment, { id: 'lead-1', email: 'lead@acme.com' }, { byThread: true });
    expect(found.map((f) => f.id)).toEqual(['r7']);
    expect(leadFindMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', id: { not: 'lead-1' } });
    expect(enrollmentFindMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', leadId: { in: ['lead-bob', 'lead-carol'] }, status: { in: ['ACTIVE', 'PENDING_APPROVAL', 'WAITING_HUMAN', 'PAUSED'] } });
  });

  it('on: nothing sent yet (or no message ids) means no thread query at all', async () => {
    emailFindMany.mockResolvedValueOnce([]);
    eventFindMany.mockResolvedValueOnce([]);
    expect(await findNewReplies(enrollment, { email: 'lead@acme.com' }, { byThread: true })).toEqual([]);
    expect(emailFindMany).toHaveBeenCalledTimes(1);

    emailFindMany.mockReset();
    emailFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ messageId: null, fromAddress: 'owner@zodo.test' }]);
    sentEmails();
    expect(await findNewReplies(enrollment, { email: 'lead@acme.com' }, { byThread: true })).toEqual([]);
    expect(emailFindMany).toHaveBeenCalledTimes(2);
  });

  it('on: without an enrollment id there is nothing to match, so only the address is used', async () => {
    emailFindMany.mockResolvedValueOnce([]);
    await findNewReplies({ tenantId: 't1', startedAt: started }, { email: 'lead@acme.com' }, { byThread: true });
    expect(eventFindMany).not.toHaveBeenCalled();
  });

  it('on: a lead without an email can still be linked by thread; replies at or before the last handled one are left out', async () => {
    emailFindMany
      .mockResolvedValueOnce([{ messageId: '<ai-1@zodo.test>', fromAddress: 'owner@zodo.test' }])
      .mockResolvedValueOnce([row('old', 'boss@acme.com', '2026-12-02T00:00:00Z'), row('new', 'boss@acme.com', '2026-12-06T00:00:00Z')]);
    sentEmails();
    const found = await findNewReplies({ ...enrollment, lastInboundAt: new Date('2026-12-05T00:00:00Z') }, { email: null }, { byThread: true });
    expect(found.map((f) => f.id)).toEqual(['new']);
  });

  it('on: a bounce names the AI email too, but it is not a reply', async () => {
    emailFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ messageId: '<ai-1@zodo.test>', fromAddress: 'owner@zodo.test' }])
      .mockResolvedValueOnce([row('b1', 'MAILER-DAEMON@mx.acme.com', '2026-12-04T00:00:00Z'), row('b2', '', '2026-12-04T00:01:00Z'), row('r8', 'boss@acme.com', '2026-12-04T00:02:00Z')]);
    sentEmails();
    expect((await findNewReplies(enrollment, { email: 'lead@acme.com' }, { byThread: true })).map((f) => f.id)).toEqual(['r8']);
    for (const a of ['postmaster@x.com', 'MicrosoftExchange329e71ec@x.com', null]) expect(isMailSystemAddress(a)).toBe(true);
    for (const a of ['post@x.com', 'boss@postmaster.com']) expect(isMailSystemAddress(a)).toBe(false);
  });
});

describe('nextReplyBatch (the lead\'s own words win over another sender)', () => {
  const r = (id: string, matchedBy: 'ADDRESS' | 'THREAD') => ({ id, matchedBy, subject: '', bodyText: '', at: started, fromAddress: 'x@y.z' });
  const ids = (list: ReturnType<typeof r>[]) => nextReplyBatch(list).map((x) => x.id);
  it('only one kind: everything at once, as before', () => {
    expect(ids([r('a', 'ADDRESS'), r('b', 'ADDRESS')])).toEqual(['a', 'b']);
    expect(ids([r('a', 'THREAD'), r('b', 'THREAD')])).toEqual(['a', 'b']);
  });
  it('mixed: up to the newest own reply; a later one from another address waits for the next check', () => {
    expect(ids([r('own', 'ADDRESS'), r('boss', 'THREAD')])).toEqual(['own']);
    expect(ids([r('boss', 'THREAD'), r('own', 'ADDRESS')])).toEqual(['boss', 'own']);
  });
  it('at the same moment the own reply sorts last, so it is the one that decides', async () => {
    emailFindMany
      .mockResolvedValueOnce([row('own', 'lead@acme.com', '2026-12-04T00:00:00Z')])
      .mockResolvedValueOnce([{ messageId: '<ai-1@zodo.test>', fromAddress: 'owner@zodo.test' }])
      .mockResolvedValueOnce([row('boss', 'boss@acme.com', '2026-12-04T00:00:00Z')]);
    eventFindMany.mockResolvedValueOnce([{ emailId: 'sent-1' }]);
    expect((await findNewReplies(enrollment, { email: 'lead@acme.com' }, { byThread: true })).map((f) => f.id)).toEqual(['boss', 'own']);
  });
});
