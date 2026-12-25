// Server side of the final end-to-end test E1-E9. Start run-server.sh first, then: node e2e.js <work dir>
const L = require('./lib');
const { prisma, call, must, control, state, run, check } = L;
const WORK = process.argv[2];
const RUN = Date.now().toString(36).slice(-5);
const MIN = 60_000;
const DAY = 86_400_000;
const later = (ms) => new Date(Date.now() + ms);

const KNOWLEDGE = {
  pitch: 'We build a CRM that keeps follow-ups on time',
  callToAction: 'a short call',
  products: [{ name: 'Northwind CRM', description: 'a CRM for small sales teams', price: '20 dollars per user a month' }],
  faqs: [{ question: 'Is there a free trial?', answer: 'Yes, there is a 14 day free trial.' }],
};

async function business(label) {
  const email = `owner-${label}-${RUN}@e2e-qa.invalid`;
  await must(null, 'POST', '/auth/signup/otp/send', { email });
  await new Promise((r) => setTimeout(r, 1500));
  const mail = [...(await state()).sent].reverse().find((m) => m.to.includes(email));
  const otp = (/\b(\d{6})\b/.exec(mail ? mail.text : '') || [])[1];
  await must(null, 'POST', '/auth/signup/otp/verify', { email, otp });
  const auth = await must(null, 'POST', '/auth/register', { email, password: L.PASSWORD, firstName: 'Sam', lastName: label, tenantName: `${label} Paper ${RUN}` });
  const token = auth.accessToken || auth.tokens?.accessToken || auth.token;
  if (!token) throw new Error(`no token in ${JSON.stringify(Object.keys(auth))}`);
  const user = await prisma.user.findUnique({ where: { email } });
  const employee = await prisma.employee.findFirst({ where: { userId: user.id } });
  const mailbox = `sales-${label}-${RUN}@e2e-qa.invalid`.toLowerCase();
  await must(token, 'POST', '/emails/accounts', {
    address: mailbox,
    smtp: { host: '127.0.0.1', port: 3428, username: mailbox, password: 'stand-in', encryption: 'NONE', senderName: 'Sam', senderEmail: mailbox },
    imap: { host: '127.0.0.1', port: 993, username: mailbox, password: 'stand-in', encryption: 'NONE' },
  });
  return { label, email, token, userId: user.id, tenantId: employee.tenantId, employeeId: employee.id, mailbox };
}

// Made-up numbers from the range reserved for fiction.
let phones = 0;
const nextPhone = () => `+1416555${String(100 + ++phones).padStart(4, '0')}`;
const settings = (b, data) => must(b.token, 'PUT', '/ai-rep/settings', data);
async function lead(b, first, extra = {}) {
  const email = `${first.toLowerCase()}-${b.label}-${RUN}@lead.invalid`.toLowerCase();
  const made = await must(b.token, 'POST', '/leads', { firstName: first, lastName: 'Testperson', email, companyName: `${first} Works`, phone: nextPhone(), assignedToId: b.employeeId, ...extra });
  return { ...(made.lead || made), email };
}
const enrollment = (b, leadId) => prisma.aiRepEnrollment.findFirst({ where: { tenantId: b.tenantId, leadId } });
const enroll = async (b, l) => (await must(b.token, 'POST', '/ai-rep/enrollments', { leadIds: [l.id] })).results[0];
const sentTo = async (address) => (await state()).sent.filter((m) => m.to.map((x) => x.toLowerCase()).includes(address.toLowerCase()));
/** The engine on one lead now (or at a chosen time), as the worker would. */
const step = async (b, l, at) => run('process', at || new Date(), (await enrollment(b, l.id)).id);
/** Adds the lead and approves the first email. */
async function firstEmail(b, l) {
  await enroll(b, l);
  await step(b, l);
  const row = await enrollment(b, l.id);
  if (row.status === 'PENDING_APPROVAL') await must(b.token, 'POST', `/ai-rep/enrollments/${row.id}/approve`, {});
  return (await sentTo(l.email)).at(-1);
}
/** The lead answers: delivered to the mail stand-in, fetched by the app's own IMAP code, then handled by the engine. */
async function reply(b, l, text, { from, subject } = {}) {
  const last = (await sentTo(l.email)).at(-1);
  await control('deliver', { from: from || l.email, to: b.mailbox, subject: subject || `Re: ${last ? last.subject : 'hello'}`, inReplyTo: last?.messageId, text });
  const fetched = await call(b.token, 'POST', '/emails/fetch-now', {});
  if (fetched.status >= 300) throw new Error(`fetch-now ${fetched.status} ${fetched.text.slice(0, 300)}`);
  return step(b, l, later(MIN));
}

const E = {};
const ctx = {};

E.E1 = async () => {
  const b = (ctx.a = await business('a'));
  await settings(b, { knowledge: KNOWLEDGE, quietStart: '00:00', quietEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6], maxPerLeadPerDay: 10 });
  const saved = await settings(b, { enabled: true, mode: 'APPROVE_FIRST' });
  check('E1', 'knowledge saved and the AI Sales Rep switched on', (saved.settings || saved).enabled === true, saved);
  const l = (ctx.ada = await lead(b, 'Ada'));
  const added = await enroll(b, l);
  check('E1', 'the lead is added', added.enrolled, added);
  await step(b, l);
  const row = await enrollment(b, l.id);
  check('E1', 'approve first: a draft waits and nothing is sent', row.status === 'PENDING_APPROVAL' && (await sentTo(l.email)).length === 0, { status: row.status });
  const approvals = await Promise.all([1, 2].map(() => call(b.token, 'POST', `/ai-rep/enrollments/${row.id}/approve`, {})));
  await step(b, l);
  await run('tick', new Date());
  const mails = await sentTo(l.email);
  check('E1', 'sent exactly once although approved twice at once', mails.length === 1, { sent: mails.length, statuses: approvals.map((a) => a.status) });
  check('E1', 'the email has the unsubscribe line', /Don.t want these emails\?/.test(mails[0]?.text || ''), mails[0]?.text);
};

E.E2 = async () => {
  const b = ctx.a;
  await settings(b, { mode: 'AUTOPILOT', knowledgeGapsEnabled: true });
  const known = await lead(b, 'Bea');
  await firstEmail(b, known);
  await reply(b, known, 'Is there a free trial?');
  const answers = await sentTo(known.email);
  check('E2', 'a known question is answered from the knowledge', answers.length === 2 && /14 day free trial/.test(answers[1].text), answers.map((m) => m.text.slice(0, 120)));
  const unknown = await lead(b, 'Cal');
  await firstEmail(b, unknown);
  await reply(b, unknown, 'Can it connect with Ledgerline accounting?');
  const row = await enrollment(b, unknown.id);
  check('E2', 'an unknown question goes to a person, unanswered', row.status === 'WAITING_HUMAN' && (await sentTo(unknown.email)).length === 1, { status: row.status, sent: (await sentTo(unknown.email)).length });
  const gaps = await must(b.token, 'GET', '/ai-rep/gaps');
  const list = gaps.gaps || gaps.items || gaps;
  const gap = (Array.isArray(list) ? list : []).find((g) => /Ledgerline/i.test(g.question));
  check('E2', 'it appears as a gap', Boolean(gap), gaps);
  if (!gap) return;
  const done = await call(b.token, 'POST', `/ai-rep/gaps/${gap.id}/answer`, { question: gap.question, answer: 'Yes, it connects with Ledgerline accounting.' });
  check('E2', 'the owner answers it', done.status === 200, done.text.slice(0, 300));
  const next = await lead(b, 'Dee');
  await firstEmail(b, next);
  await reply(b, next, 'Can it connect with Ledgerline accounting?');
  const got = await sentTo(next.email);
  check('E2', 'the next lead gets the answer', got.length === 2 && /connects with Ledgerline/.test(got[1].text), got.map((m) => m.text.slice(0, 120)));
};

module.exports = { E, ctx, L, business, settings, lead, enroll, enrollment, sentTo, step, firstEmail, reply, later, MIN, DAY, RUN, WORK };

if (require.main === module) {
  (async () => {
    for (const file of ['./e3-e4', './e5-e8']) { try { require(file); } catch (error) { if (!String(error.message).includes(`'${file}'`)) throw error; } }
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
    for (const [id, fn] of Object.entries(E)) {
      if (only && !only.includes(id)) continue;
      try { await fn(); } catch (error) { check(id, 'the step ran to its end', false, error.message.slice(0, 900)); }
    }
    const s = await state();
    console.log(`SUMMARY ${L.results.filter((r) => r.ok).length} pass, ${L.results.filter((r) => !r.ok).length} fail; outside requests sent to the stand-in: ${[...new Set(s.external.map((e) => new URL(e.url).hostname))].join(', ') || 'none'}`);
    L.save(WORK, { run: RUN, a: ctx.a && { ...ctx.a, token: undefined }, b: ctx.b && { ...ctx.b, token: undefined }, links: ctx.links });
    await prisma.$disconnect();
  })();
}
