// E3 booking and E4 calls, through the public pages, the signed webhooks and the worker's functions.
const crypto = require('crypto');
const h = require('./e2e');
const { E, ctx, L, DAY, MIN } = h;
const { prisma, call, must, control, state, run, check } = L;
const PUBLIC = `${L.API}/public/booking`;

const hits = (mails, pattern) => mails.filter((m) => pattern.test(`${m.subject}\n${m.text}`));
const hasIcs = (m) => (m.attachments || []).some((a) => /BEGIN:VCALENDAR/.test(a.content));
const enr = (b, l) => h.enrollment(b, l.id);

E.E3 = async () => {
  const b = ctx.a;
  await must(b.token, 'PUT', '/ai-rep/booking/availability', { enabled: true, bufferMinutes: 0 });
  await h.settings(b, { bookingEnabled: true, mode: 'AUTOPILOT' });
  const got = await must(b.token, 'GET', '/ai-rep/booking/availability');
  const link = (got.availability || got).link.split('/').filter(Boolean).pop();
  ctx.links = { booking: `/book/${link}` };
  const eve = await h.lead(b, 'Eve');
  await h.firstEmail(b, eve);
  await h.reply(b, eve, 'Can we talk next week?');
  const offered = (await enr(b, eve)).offeredSlots || [];
  check('E3', 'the lead who wants to talk is offered times by email', offered.length === 3 && (await h.sentTo(eve.email)).length === 2, { offered, sent: (await h.sentTo(eve.email)).length });
  if (!offered.length) return;
  // The latest offered time, so both reminders can be seen.
  const pick = offered.length;
  const wanted = offered[pick - 1].startsAt;
  const last = (await h.sentTo(eve.email)).at(-1);
  await control('deliver', { from: eve.email, to: b.mailbox, subject: `Re: ${last.subject}`, inReplyTo: last.messageId, text: `Number ${pick} please` });
  await must(b.token, 'POST', '/emails/fetch-now', {});
  const guest = `guest-${h.RUN}@lead.invalid`;
  const [, viaLink] = await Promise.all([
    h.step(b, eve, h.later(MIN)),
    call(null, 'POST', `${PUBLIC}/${link}/book`, { startsAt: wanted, name: 'Gil Guest', email: guest, timezone: 'America/Toronto' }),
  ]);
  const meetings = await prisma.aiRepMeeting.findMany({ where: { tenantId: b.tenantId, status: 'BOOKED' } });
  const atThatTime = meetings.filter((m) => m.startsAt.toISOString() === wanted);
  check('E3', 'the same time taken at the same moment: exactly one meeting', atThatTime.length === 1, { atThatTime: atThatTime.length, link: viaLink.status });
  const leadWon = atThatTime[0] && atThatTime[0].leadId === eve.id;
  const winner = leadWon ? eve.email : guest;
  const told = leadWon ? viaLink.status === 409 : (await h.sentTo(eve.email)).length === 3 && (await enr(b, eve)).offeredSlots?.filter((s) => !s.past).every((s) => s.startsAt !== wanted);
  check('E3', `the one who lost (${leadWon ? 'the link guest' : 'the lead'}) is offered other times`, told, { link: viaLink.text.slice(0, 200) });
  const meeting = atThatTime[0];
  if (!meeting) return;
  const confirmations = hits(await h.sentTo(winner), /confirm|booked|scheduled/i);
  check('E3', 'one confirmation, with the link to the page that adds it to a calendar', confirmations.length === 1 && confirmations[0].text.includes(`/book/manage/${meeting.manageToken}`), { n: confirmations.length });
  console.log(`NOTE E3 the confirmation email ${confirmations.some(hasIcs) ? 'carries' : 'does not carry'} an .ics attachment`);
  const ics = await call(null, 'GET', `${PUBLIC}/manage/${meeting.manageToken}/ics`);
  check('E3', 'the .ics download holds that meeting', ics.status === 200 && ics.text.includes('BEGIN:VEVENT'), ics.status);

  // Reminders, seen from 23 hours and from 30 minutes before (the booking is moved into the past of "told" by the clock given).
  const before = (await h.sentTo(winner)).length;
  const start = meeting.startsAt.getTime();
  await run('meetings', new Date(start - 23 * 3600_000), b.tenantId);
  await run('meetings', new Date(start - 23 * 3600_000), b.tenantId);
  const after24 = (await h.sentTo(winner)).length;
  await run('meetings', new Date(start - 30 * MIN), b.tenantId);
  await run('meetings', new Date(start - 30 * MIN), b.tenantId);
  const after1 = (await h.sentTo(winner)).length;
  const bookedAhead = start - Date.now();
  check('E3', `reminders: each once (meeting ${Math.round(bookedAhead / 3600_000)} h ahead)`, after24 - before === (bookedAhead >= 20 * 3600_000 ? 1 : 0) && after1 - after24 === 1, { first: after24 - before, second: after1 - after24 });

  // Move from the guest's own link.
  const slots = await must(null, 'GET', `${PUBLIC}/manage/${meeting.manageToken}/slots`);
  const target = (slots.slots || []).map((s) => s.startsAt).find((s) => s !== wanted && new Date(s).getTime() > start + DAY);
  const n = (await h.sentTo(winner)).length;
  const moved = await call(null, 'POST', `${PUBLIC}/manage/${meeting.manageToken}/reschedule`, { startsAt: target });
  const movedMail = (await h.sentTo(winner)).slice(n);
  check('E3', 'the guest moves it and is told once', moved.status === 200 && movedMail.length === 1, { status: moved.status, mails: movedMail.map((m) => m.subject) });
  check('E3', 'the old time is free again', (await must(null, 'GET', `${PUBLIC}/${link}/slots`)).slots.some((s) => s.startsAt === wanted), wanted);
  const m = (await h.sentTo(winner)).length;
  const cancelled = await call(null, 'POST', `${PUBLIC}/manage/${meeting.manageToken}/cancel`, {});
  await call(null, 'POST', `${PUBLIC}/manage/${meeting.manageToken}/cancel`, {});
  const cancelMail = (await h.sentTo(winner)).slice(m);
  check('E3', 'the guest cancels: told once, although cancelled twice', cancelled.status === 200 && cancelMail.length === 1, cancelMail.map((x) => x.subject));
  check('E3', 'no reminder for a cancelled meeting', (await run('meetings', new Date(new Date(target).getTime() - 30 * MIN), b.tenantId)) === 0);
  ctx.links.manage = `/book/manage/${meeting.manageToken}`;
};

/* ── E4 ───────────────────────────────────────────────────────────────── */
const SECRET = 'e2e-only-webhook-secret-0123456789';
const sign = (raw) => { const t = Math.floor(Date.now() / 1000); return `t=${t},v1=${crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex')}`; };
async function post(url, body, headers = {}) {
  const raw = JSON.stringify(body);
  const res = await fetch(`${L.API}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-signature': sign(raw), ...headers }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const callsOf = (b, l) => prisma.aiRepCall.findMany({ where: { tenantId: b.tenantId, leadId: l.id }, orderBy: { startedAt: 'asc' } });
async function calledLead(b, first) {
  const l = await h.lead(b, first, { country: 'Canada' });
  await h.enroll(b, l);
  await h.step(b, l);
  return { l, row: (await callsOf(b, l)).at(-1) };
}
const finished = (row, extra) => ({ id: `ev_${crypto.randomBytes(6).toString('hex')}`, type: 'call.finished', callId: row.platformCallId, idempotencyKey: row.idempotencyKey, status: 'COMPLETED', durationSeconds: 90, summary: 'They talked.', ...extra });
const result = async (b, row, extra) => { const r = await post(`/public/ai-rep/voice-events/${b.tenantId}`, finished(row, extra)); await wait(1500); return r; };
const tool = (b, l, row, name, args) => {
  const requestId = crypto.randomUUID();
  return post(`/public/ai-rep/voice-events/${b.tenantId}/tools/${name}`, { tool: name, callId: row.platformCallId, externalLeadId: l.id, arguments: args, requestId }, { 'x-agent-tool': name, 'x-agent-event-id': requestId });
};

E.E4 = async () => {
  const b = ctx.a;
  await must(b.token, 'PUT', '/ai-rep/calls/connection', { baseUrl: 'http://127.0.0.1:3429/voice', apiKey: 'stand-in', webhookSecret: SECRET, enabled: true });
  await h.settings(b, { callsEnabled: true, voiceAgentId: 'agent-e2e', plan: [{ channel: 'CALL', day: 0 }, { channel: 'CALL', day: 1 }, { channel: 'EMAIL', day: 3 }], callStart: '00:00', callEnd: '23:59', callDays: [0, 1, 2, 3, 4, 5, 6], bestCallTimeEnabled: true });

  const one = await calledLead(b, 'Fay');
  check('E4', 'a call is placed through the calling platform', Boolean(one.row?.platformCallId), one.row);
  if (!one.row?.platformCallId) return;
  const price = await tool(b, one.l, one.row, 'get_product_info', { name: 'Northwind CRM' });
  check('E4', 'price lookup during the call gives the saved price', price.status === 200 && JSON.stringify(price.body).includes('20 dollars'), price);
  const free = await tool(b, one.l, one.row, 'check_availability', {});
  const slot = (JSON.stringify(free.body).match(/\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)/) || [])[0];
  const booked = await tool(b, one.l, one.row, 'book_meeting', { slot: slot || 'none' });
  const meeting = await prisma.aiRepMeeting.findFirst({ where: { tenantId: b.tenantId, leadId: one.l.id, status: 'BOOKED' } });
  check('E4', 'booking during the call makes one meeting', Boolean(meeting) && booked.status === 200, { free: free.body, booked: booked.body });
  const done = await result(b, one.row, { salesOutcome: 'MEETING_REQUESTED' });
  const stored = (await callsOf(b, one.l)).at(-1);
  check('E4', 'the signed result is recorded', done.status === 200 && stored.status === 'COMPLETED' && stored.salesOutcome === 'MEETING_REQUESTED', { done, status: stored.status });
  const forged = await fetch(`${L.API}/public/ai-rep/voice-events/${b.tenantId}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-signature': 't=1,v1=00' }, body: '{}' });
  check('E4', 'an unsigned result is refused', forged.status === 401, forged.status);

  const two = await calledLead(b, 'Hal');
  const callbackAt = new Date(Date.now() + 2 * DAY).toISOString();
  await result(b, two.row, { salesOutcome: 'CALLBACK_REQUESTED', callbackAt });
  const twoRow = await enr(b, two.l);
  check('E4', 'a callback is planned at the time asked', twoRow.nextActionType === 'CALL' && Math.abs(twoRow.nextActionAt - new Date(callbackAt)) < 60 * MIN, { type: twoRow.nextActionType, at: twoRow.nextActionAt, asked: callbackAt, status: twoRow.status });
  await h.step(b, two.l, new Date(new Date(callbackAt).getTime() + MIN));
  check('E4', 'and placed when it comes', (await callsOf(b, two.l)).length === 2, (await callsOf(b, two.l)).length);

  const three = await calledLead(b, 'Ivy');
  await result(b, three.row, { salesOutcome: 'DO_NOT_CALL' });
  await h.step(b, three.l, h.later(5 * DAY));
  check('E4', 'do-not-call: no further call', (await callsOf(b, three.l)).length === 1, { calls: (await callsOf(b, three.l)).length, status: (await enr(b, three.l)).status });

  // Missed call at the best hour: 60 answered calls of this business, nearly all answered at 15:00 Toronto time.
  const four = await calledLead(b, 'Jon');
  const base = Date.parse(new Date(Date.now() - 20 * DAY).toISOString().slice(0, 10)); // midnight UTC, 20 days ago
  await prisma.aiRepCall.createMany({
    data: Array.from({ length: 90 }, (_, i) => {
      const good = i < 60;
      const at = new Date(base - (i % 10) * DAY + (good ? 20 : 15) * 3600_000); // 20:00 UTC = 15:00 Toronto in winter
      return { tenantId: b.tenantId, enrollmentId: four.row.enrollmentId, leadId: four.l.id, idempotencyKey: `hist-${h.RUN}-${i}`, toNumber: '+14165550000', status: good ? 'COMPLETED' : 'NO_ANSWER', startedAt: at, createdAt: at, endedAt: at, resultHandledAt: at, attempt: 1 };
    }),
  });
  await result(b, four.row, { status: 'NO_ANSWER', salesOutcome: null, durationSeconds: 0 });
  const retry = await enr(b, four.l);
  const hour = retry.nextActionAt && new Intl.DateTimeFormat('en-CA', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/Toronto' }).format(retry.nextActionAt);
  const event = await prisma.aiRepEvent.findFirst({ where: { tenantId: b.tenantId, leadId: four.l.id, summary: { contains: 'best time to call' } } });
  check('E4', 'a missed call is retried at the best hour (15:00)', hour === '15' && Boolean(event), { at: retry.nextActionAt, hour, type: retry.nextActionType });
  // The made-up history is taken out again so the reports below count only what happened in this run.
  await prisma.aiRepCall.deleteMany({ where: { tenantId: b.tenantId, idempotencyKey: { startsWith: `hist-${h.RUN}-` } } });
  await h.settings(b, { callsEnabled: false, plan: null });
};
