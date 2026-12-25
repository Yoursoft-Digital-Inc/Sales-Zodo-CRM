// E5 WhatsApp and SMS through Twilio's signed webhook, E6 re-engagement, E7 reports against a hand count, E8 isolation and the off switch.
const crypto = require('crypto');
const h = require('./e2e');
const { E, ctx, L, DAY, MIN } = h;
const { prisma, call, must, control, state, run, check } = L;

const TOKEN = 'e2e-only-twilio-token-0123456789abcdef';
const SMS_FROM = '+14165550901';
const WA_FROM = '+14165550902';
const SID = `AC${'7'.repeat(32)}`;
const enr = (b, l) => h.enrollment(b, l.id);
const outbound = async (to) => (await state()).twilio.filter((m) => (m.To || '').replace('whatsapp:', '') === to);

/** A message from the lead, posted as Twilio posts it, signed with the business's token. */
async function incoming(channel, from, to, text) {
  const url = '/api/v1/public/twilio/messaging/inbound';
  const prefix = channel === 'WHATSAPP' ? 'whatsapp:' : '';
  const fields = { AccountSid: SID, MessageSid: `SM${crypto.randomBytes(16).toString('hex')}`, From: `${prefix}${from}`, To: `${prefix}${to}`, Body: text, NumMedia: '0' };
  const data = Object.keys(fields).sort().reduce((acc, k) => acc + k + fields[k], `https://api.e2e.invalid${url}`);
  const res = await fetch(`${L.API.replace('/api/v1', '')}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': crypto.createHmac('sha1', TOKEN).update(data).digest('base64') },
    body: new URLSearchParams(fields).toString(),
  });
  await new Promise((r) => setTimeout(r, 800));
  return res.status;
}

/** Twilio's delivery report for everything sent to this number, to the callback address the app gave it. */
async function delivered(phone) {
  for (const m of await outbound(phone)) {
    const url = new URL(m.StatusCallback);
    const fields = { AccountSid: SID, MessageSid: m.sid, MessageStatus: 'delivered', From: m.From || '', To: m.To };
    const data = Object.keys(fields).sort().reduce((acc, k) => acc + k + fields[k], `https://api.e2e.invalid${url.pathname}${url.search}`);
    await fetch(`${L.API.replace('/api/v1', '')}${url.pathname}${url.search}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': crypto.createHmac('sha1', TOKEN).update(data).digest('base64') },
      body: new URLSearchParams(fields).toString(),
    });
  }
  await new Promise((r) => setTimeout(r, 800));
}

E.E5 = async () => {
  const b = ctx.a;
  await must(b.token, 'PUT', '/ai-rep/messaging/connection', { accountSid: SID, authToken: TOKEN, smsFrom: SMS_FROM, whatsappFrom: WA_FROM });
  await h.settings(b, { smsEnabled: true, whatsappEnabled: true, messageStart: '00:00', messageEnd: '23:59', maxMessagesPerLeadPerDay: 10, mode: 'AUTOPILOT' });
  for (const [channel, ours, first] of [['WHATSAPP', WA_FROM, 'Kim'], ['SMS', SMS_FROM, 'Lou']]) {
    const l = await h.lead(b, first, { country: 'Canada' });
    const phone = (await prisma.lead.findUnique({ where: { id: l.id } })).phone;
    await must(b.token, 'PUT', `/ai-rep/leads/${l.id}/messaging-consent`, { sms: true, whatsapp: true });
    await h.firstEmail(b, l);
    const status = await incoming(channel, phone, ours, 'Is there a free trial?');
    check('E5', `${channel}: the signed message is accepted`, status < 300, status);
    await run('wakeups', h.later(3 * MIN));
    await h.step(b, l, h.later(4 * MIN));
    const answers = await outbound(phone);
    check('E5', `${channel}: the question is answered on the same channel, once`, answers.length === 1 && /14 day free trial/.test(answers[0].Body || '') && (channel === 'WHATSAPP') === /^whatsapp:/.test(answers[0].To), { answers: answers.map((a) => [a.To, a.Body]), status: (await enr(b, l))?.status });
    await incoming(channel, phone, ours, 'STOP');
    await run('wakeups', h.later(10 * MIN));
    await h.step(b, l, h.later(11 * MIN));
    await h.step(b, l, h.later(8 * DAY));
    const after = (await outbound(phone)).slice(answers.length);
    const manual = await call(b.token, 'POST', `/ai-rep/leads/${l.id}/messages`, { channel, text: 'hello again', clientKey: crypto.randomUUID() });
    check('E5', `${channel}: after STOP nothing but at most its one confirmation is sent, by the AI or by hand`, after.every((m) => /unsubscrib|no more|will not|stop/i.test(m.Body || '')) && after.length <= 1 && manual.status >= 400 && (await outbound(phone)).length === answers.length + after.length, { after: after.map((a) => a.Body), manual: manual.status });
    await delivered(phone);
  }
};

/* ── E6 ───────────────────────────────────────────────────────────────── */
E.E6 = async () => {
  const b = ctx.a;
  await h.settings(b, { reengageEnabled: true, reengageAfterDays: 60, emailSteps: 2, stepGapDays: [0, 3], smsEnabled: false, whatsappEnabled: false, bookingEnabled: false, mode: 'AUTOPILOT' });
  const quiet = await h.lead(b, 'Mia');
  const opted = await h.lead(b, 'Ned');
  for (const l of [quiet, opted]) {
    await h.firstEmail(b, l);
    for (const days of [4, 8, 12]) await h.step(b, l, h.later(days * DAY));
  }
  const rows = await Promise.all([quiet, opted].map((l) => enr(b, l)));
  check('E6', 'both runs ran out with no response', rows.every((r) => r.status === 'COMPLETED' && r.outcome === 'NO_RESPONSE'), rows.map((r) => [r.status, r.outcome]));
  const mail = (await h.sentTo(opted.email)).at(-1);
  const unsubscribe = (/https:\/\/api\.e2e\.invalid(\S+unsubscribe\S+)/.exec(mail.text) || [])[1];
  const out = await fetch(`${L.API.replace('/api/v1', '')}${unsubscribe}`, { method: 'POST' });
  check('E6', 'one opts out by the unsubscribe link in the email', out.status < 300 && Boolean(await prisma.emailSuppression.findFirst({ where: { tenantId: b.tenantId, email: opted.email } })), out.status);
  const before = [(await h.sentTo(quiet.email)).length, (await h.sentTo(opted.email)).length];
  const early = await run('reengage', h.later(50 * DAY));
  check('E6', 'nothing before 60 days', (await enr(b, quiet)).status === 'COMPLETED', early);
  await run('reengage', h.later(75 * DAY));
  await run('reengage', h.later(75 * DAY));
  await h.step(b, quiet, h.later(75 * DAY + MIN));
  await h.step(b, opted, h.later(75 * DAY + MIN));
  const mine = await h.sentTo(quiet.email);
  const subjects = mine.map((m) => m.subject);
  check('E6', 'the quiet lead comes back with one email and a new opening', mine.length === before[0] + 1 && !subjects.slice(0, -1).includes(subjects.at(-1)), subjects);
  check('E6', 'the opted-out lead does not', (await h.sentTo(opted.email)).length === before[1] && (await enr(b, opted)).status !== 'ACTIVE', (await enr(b, opted)).status);
};

/* ── E7 ───────────────────────────────────────────────────────────────── */
E.E7 = async () => {
  const b = ctx.a;
  const results = await must(b.token, 'GET', '/ai-rep/reports/results');
  const t = { tenantId: b.tenantId };
  const events = (type) => prisma.aiRepEvent.findMany({ where: { ...t, type }, select: { leadId: true, metadata: true } });
  const distinct = (rows) => new Set(rows.map((r) => r.leadId)).size;
  const hand = {
    enrolled: await prisma.aiRepEnrollment.count({ where: t }),
    emailsSent: (await events('EMAIL_SENT')).length + (await events('AUTO_REPLIED')).length,
    repliedLeads: distinct([...(await events('REPLY_RECEIVED')), ...(await events('MESSAGE_RECEIVED'))]),
    meetings: await prisma.aiRepMeeting.count({ where: t }),
    calls: await prisma.aiRepCall.count({ where: t }),
    reengaged: (await events('ENROLLED')).filter((e) => e.metadata?.reengaged).length,
    gaps: await prisma.aiRepKnowledgeGap.count({ where: t }),
  };
  // The CSV is built in the browser by this function of the frontend: the same one is run here on the real answer.
  const csv = buildCsv(results);
  ctx.report = { hand, results, csv };
  console.log(`NOTE E7 hand count ${JSON.stringify(hand)}`);
  require('fs').writeFileSync(require('path').join(h.WORK, 'report.json'), JSON.stringify({ hand, results }, null, 1));
  require('fs').writeFileSync(require('path').join(h.WORK, 'report.csv'), csv);

  const answered = await prisma.aiRepCall.count({ where: { ...t, status: 'COMPLETED' } });
  const finishedCalls = await prisma.aiRepCall.count({ where: { ...t, status: { in: ['COMPLETED', 'NO_ANSWER', 'BUSY', 'VOICEMAIL'] } } });
  const mails = (await state()).sent.filter((m) => m.from.startsWith(`sales-a-${h.RUN}`));
  const texts = (await state()).twilio.length;
  const stage = (key) => results.funnel.stages.find((x) => x.key === key).count;
  const channel = (name) => results.channels[name];
  const meetingRows = await prisma.aiRepMeeting.findMany({ where: t });
  const same = (name, got, want) => check('E7', `${name}: ${want} by hand`, JSON.stringify(got) === JSON.stringify(want), { report: got, hand: want });
  same('leads enrolled', stage('enrolled'), hand.enrolled);
  same('emails that left the mailbox, meeting notices to guests apart', channel('email').sent + channel('email').autoReplies, hand.emailsSent);
  same('calls with a result', channel('calls').placed, finishedCalls);
  same('calls answered', channel('calls').answered, answered);
  same('texts sent (SMS and WhatsApp, as Twilio got them)', channel('sms').sent + channel('whatsapp').sent, texts);
  same('meetings booked and cancelled', [results.meetings.booked, results.meetings.cancelled], [meetingRows.filter((m) => m.status === 'BOOKED').length, meetingRows.filter((m) => m.status === 'CANCELLED').length]);
  same('leads written to again', (results.reengagement || results.reengage)?.reengaged ?? (results.reengagement || results.reengage)?.started, 1);
  same('email opt-outs (one, by the unsubscribe link in E6)', results.optOuts.find((o) => o.channel === 'EMAIL').optedOut, 1);
  console.log(`NOTE E7 mails from the mailbox at the stand-in: ${mails.length}; report keys: ${Object.keys(results).join(' ')}`);
};

function buildCsv(report) {
  const ts = require('typescript');
  const fs = require('fs');
  const path = require('path');
  const dir = path.resolve(__dirname, '../../../frontend/src/features/ai-rep/reports');
  const load = (name) => {
    const module = { exports: {} };
    const js = ts.transpileModule(fs.readFileSync(path.join(dir, `${name}.ts`), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    new Function('require', 'module', 'exports', js)((r) => (r.startsWith('./') ? load(r.slice(2)) : {}), module, module.exports);
    return module.exports;
  };
  return load('reports-csv').buildResultsCsv(report);
}

/* ── E8 ───────────────────────────────────────────────────────────────── */
E.E8 = async () => {
  const a = ctx.a;
  const b = (ctx.b = await h.business('b'));
  const theirs = await prisma.aiRepEnrollment.findFirst({ where: { tenantId: a.tenantId, status: 'WAITING_HUMAN' } });
  const gap = await prisma.aiRepKnowledgeGap.findFirst({ where: { tenantId: a.tenantId } });
  const meeting = await prisma.aiRepMeeting.findFirst({ where: { tenantId: a.tenantId } });
  const callRow = await prisma.aiRepCall.findFirst({ where: { tenantId: a.tenantId } });
  const lists = {};
  for (const url of ['/ai-rep/enrollments', '/ai-rep/gaps', '/ai-rep/calls', '/ai-rep/booking/meetings?scope=all', '/ai-rep/reports/results', '/ai-rep/overview', '/leads', '/emails']) {
    const r = await call(b.token, 'GET', url);
    lists[url] = { status: r.status, leaks: [a.tenantId, RegExpSafe(`-a-${h.RUN}@`), theirs?.leadId, gap?.id, meeting?.id, callRow?.id].filter((x) => x && r.text.includes(x)) };
  }
  check('E8', 'a second business sees nothing of the first in any list or report', Object.values(lists).every((x) => x.status === 200 && x.leaks.length === 0), lists);
  const direct = [
    ['GET', `/ai-rep/leads/${theirs?.leadId}`], ['GET', `/leads/${theirs?.leadId}`], ['POST', `/ai-rep/enrollments/${theirs?.id}/approve`], ['POST', `/ai-rep/enrollments/${theirs?.id}/resume`],
    ['POST', `/ai-rep/gaps/${gap?.id}/dismiss`], ['POST', `/ai-rep/booking/meetings/${meeting?.id}/cancel`], ['GET', `/ai-rep/calls/${callRow?.id}`], ['GET', `/ai-rep/leads/${theirs?.leadId}/conversation`],
  ];
  const got = [];
  for (const [method, url] of direct) { const r = await call(b.token, method, url, method === 'POST' ? {} : undefined); got.push([method, url.replace(/[0-9a-f-]{36}/, ':id'), r.status, r.text.includes(`-a-${h.RUN}@`)]); }
  check('E8', 'asking for its records by id gives no data and changes nothing', got.every(([, , status, leak]) => !leak && (status === 403 || status === 404 || status === 200)) && got.filter(([m]) => m === 'POST').every(([, , status]) => status >= 400), got);
  const add = await call(b.token, 'POST', '/ai-rep/enrollments', { leadIds: [theirs?.leadId] });
  check('E8', 'its lead cannot be added by the second business', !(add.data?.results || []).some((x) => x.enrolled), add.text.slice(0, 200));

  // Off: nothing is sent. The second business has a lead added and then switches off; the first switches off with work due.
  await h.settings(b, { knowledge: { pitch: 'We sell paper', callToAction: 'a call', products: [{ name: 'Paper', description: 'office paper' }] }, quietStart: '00:00', quietEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6] });
  await h.settings(b, { enabled: true, mode: 'AUTOPILOT' });
  const zed = await h.lead(b, 'Zed');
  await h.enroll(b, zed);
  await h.settings(b, { enabled: false });
  await h.settings(a, { enabled: false });
  const before = await state();
  await h.step(b, zed, h.later(MIN));
  for (const days of [0, 4, 10, 70]) for (const fn of ['tick', 'wakeups', 'maintenance', 'reengage', 'meetings']) await run(fn, h.later(days * DAY + MIN));
  const after = await state();
  // Only this run's two businesses: the database may hold earlier runs' businesses, which are still switched on.
  const aiMail = after.sent.slice(before.sent.length).filter((m) => m.to.join().includes(h.RUN) && !/Reminder:/.test(m.subject));
  check('E8', 'with the AI Sales Rep off no email, message or call goes out', aiMail.length === 0 && after.twilio.length === before.twilio.length && after.voice.filter((v) => /\/calls$/.test(v.path) && v.method === 'POST').length === before.voice.filter((v) => /\/calls$/.test(v.path) && v.method === 'POST').length, { mail: aiMail.map((m) => [m.to, m.subject]), sms: after.twilio.length - before.twilio.length });
  const reminders = after.sent.slice(before.sent.length).filter((m) => /Reminder:/.test(m.subject));
  console.log(`NOTE E8 meeting reminders sent while switched off: ${reminders.length}`);
  await h.settings(a, { enabled: true });
};
const RegExpSafe = (s) => s;
