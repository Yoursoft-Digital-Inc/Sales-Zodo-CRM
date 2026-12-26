/**
 * QA end-to-end (P4 E1-E9): local stand-ins for everything outside, loaded into the backend process with `node -r`.
 * Mail out is a small SMTP server, mail in is a fake IMAP client, the model, Twilio and the calling platform are one
 * local HTTP server, and a control port lets the driver run the worker's own functions at a chosen time.
 * Any request to a host that is not this machine is rewritten to the stand-in and written down; the sandbox around the
 * process (run-server.sh) refuses outbound connections anyway.
 */
// The app's own server listens on all interfaces; for this run it is kept to this machine.
const netListen = require('net').Server.prototype.listen;
require('net').Server.prototype.listen = function (...args) {
  if (Number(args[0]) === Number(process.env.PORT) && typeof args[1] !== 'string') args.splice(1, 0, '127.0.0.1');
  return netListen.apply(this, args);
};

const Module = require('module');
const http = require('http');
const net = require('net');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.STANDIN_PORT || 3429);
const SMTP_PORT = Number(process.env.STANDIN_SMTP_PORT || 3428);
const state = { sent: [], model: [], twilio: [], voice: [], external: [], inbox: {}, uid: 0, modelDown: false };
const SRC = path.resolve(__dirname, '../../src');

/* ── outside requests ─────────────────────────────────────────────────── */
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const realFetch = global.fetch;
global.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
  if (LOCAL.has(url.hostname)) return realFetch(input, init);
  state.external.push({ at: new Date().toISOString(), method: (init && init.method) || 'GET', url: `${url.origin}${url.pathname}` });
  return realFetch(`http://127.0.0.1:${PORT}/ext/${url.hostname}${url.pathname}${url.search}`, init);
};

/* ── mail in: a fake IMAP server, seen through the imapflow client ─────── */
class FakeImapFlow {
  constructor(options) { this.user = String(options.auth.user).toLowerCase(); }
  async connect() {}
  async logout() {}
  async list() { return [{ path: 'INBOX', name: 'INBOX', specialUse: '\\Inbox', flags: new Set() }]; }
  async getMailboxLock() { return { release() {} }; }
  async search() { return (state.inbox[this.user] || []).map((m) => m.uid); }
  async *fetch(range) {
    for (const m of state.inbox[this.user] || []) {
      if (Array.isArray(range) && !range.includes(m.uid)) continue;
      yield { uid: m.uid, envelope: { messageId: m.messageId, date: m.date }, source: Buffer.from(m.raw), flags: new Set(), internalDate: m.date };
    }
  }
}
// The SMTP stand-in speaks plain text, so TLS is switched off for it (and only for it: nothing else is reachable anyway).
let plainMailer = null;
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'imapflow') return { ImapFlow: FakeImapFlow };
  const loaded = realLoad.call(this, request, parent, isMain);
  if (request !== 'nodemailer') return loaded;
  plainMailer ||= { ...loaded, createTransport: (options, defaults) => loaded.createTransport(typeof options === 'object' && options.host === '127.0.0.1' ? { ...options, secure: false, requireTLS: false, ignoreTLS: true, tls: undefined } : options, defaults) };
  return plainMailer;
};

/* ── mail out: SMTP ───────────────────────────────────────────────────── */
net.createServer((socket) => {
  let buffer = '';
  let data = null;
  let envelope = { from: '', to: [] };
  const say = (line) => socket.write(`${line}\r\n`);
  say('220 standin ESMTP');
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let at;
    while ((at = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      if (data !== null) {
        if (line === '.') { store(envelope, data.join('\r\n')); data = null; envelope = { from: '', to: [] }; say('250 ok'); }
        else data.push(line.startsWith('.') ? line.slice(1) : line);
        continue;
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === 'EHLO' || verb === 'HELO') { say('250-standin'); say('250 AUTH PLAIN LOGIN'); }
      else if (verb === 'AUTH') { if (/^AUTH LOGIN\s*$/i.test(line)) { say('334 VXNlcm5hbWU6'); socket.login = 2; } else say('235 ok'); }
      else if (socket.login) { socket.login -= 1; say(socket.login ? '334 UGFzc3dvcmQ6' : '235 ok'); }
      else if (verb === 'MAIL') { envelope.from = (line.match(/<([^>]*)>/) || [])[1] || ''; say('250 ok'); }
      else if (verb === 'RCPT') { envelope.to.push((line.match(/<([^>]*)>/) || [])[1] || ''); say('250 ok'); }
      else if (verb === 'DATA') { data = []; say('354 go'); }
      else if (verb === 'QUIT') { say('221 bye'); socket.end(); }
      else say('250 ok');
    }
  });
}).listen(SMTP_PORT, '127.0.0.1');

async function store(envelope, raw) {
  const { simpleParser } = require('mailparser');
  const mail = await simpleParser(raw);
  state.sent.push({
    at: new Date().toISOString(), from: envelope.from, to: envelope.to, subject: mail.subject || '', text: mail.text || '',
    messageId: mail.messageId, inReplyTo: mail.inReplyTo || null,
    attachments: (mail.attachments || []).map((a) => ({ filename: a.filename || '', type: a.contentType, content: a.content.toString('utf8').slice(0, 4000) })),
  });
}

/* ── the model ────────────────────────────────────────────────────────── */
const tag = (text, name) => (new RegExp(`<${name}>\\n?([\\s\\S]*?)\\n?</${name}>`).exec(text) || [])[1] || '';
const STOP = /\b(stop|unsubscribe|remove me)\b/i;
const WORDS = (s) => new Set(String(s).toLowerCase().match(/[a-z]{4,}/g) || []);
const IGNORE = new Set(['what', 'does', 'have', 'your', 'with', 'this', 'that', 'there', 'much', 'subject', 'please', 'offer']);
/** The FAQ of the business knowledge that shares the most words with the question (two at least). */
function faqFor(knowledge, question) {
  const asked = [...WORDS(question)].filter((w) => !IGNORE.has(w));
  let best = null;
  for (const [, q, answer] of knowledge.matchAll(/^FAQ: (.+?) -(?:>|&gt;) (.+)$/gm)) {
    const score = asked.filter((w) => WORDS(q).has(w)).length;
    if (score >= 2 && (!best || score > best.score)) best = { score, answer: answer.trim() };
  }
  return best;
}
function classify(all, knowledge) {
  // Only what they wrote: the subject repeats ours.
  const words = all.split('\n').filter((l) => !/^subject:/i.test(l)).join('\n');
  if (STOP.test(words)) return { category: 'unsubscribe' };
  if (/out of (the )?office/i.test(words)) return { category: 'out_of_office' };
  if (/not interested/i.test(words)) return { category: 'not_interested' };
  if (/\b(meet|talk|call me|time next week|number [1-9])\b/i.test(words)) return { category: 'meeting_request' };
  const question = words.split('\n').map((l) => l.trim()).find((l) => l.endsWith('?'));
  if (question) return { category: 'question', question, faq: faqFor(knowledge, question) };
  if (/\b(interested|sounds good|yes)\b/i.test(words)) return { category: 'interested' };
  return { category: 'other' };
}
const fill = (schema) => {
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return null;
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, v]) => [k, fill(v)]));
  return { string: '', integer: 0, number: 0, boolean: false, array: [] }[schema.type] ?? null;
};
function answerModel(body) {
  const format = body.response_format && body.response_format.json_schema;
  const system = body.messages[0].content;
  const user = body.messages[body.messages.length - 1].content;
  if (!format) return 'Noted.';
  const out = fill(format.schema);
  const knowledge = tag(user, 'business_knowledge');
  const name = format.name;
  if (name === 'email_draft') {
    const first = (/\b([A-Z][a-z]+) Testperson/.exec(user) || /First name: (\w+)/.exec(user) || [])[1] || 'there';
    const again = /new angle/i.test(`${system}\n${user}`);
    out.subject = again ? `A different way in, ${first}` : `Quick idea for ${first}`;
    out.body = again
      ? `Hi ${first},\n\nOne new thought: would a short checklist for follow-ups help your team?\n\nWould that be useful?`
      : `Hi ${first},\n\nWe build a CRM that keeps follow-ups on time.\n\nWould a short call help?`;
  } else if (name === 'ai_rep_reply' || name === 'ai_rep_message_reply') {
    const email = name === 'ai_rep_reply';
    const words = email ? tag(user, 'reply') : tag(user, 'new_messages');
    const read = classify(words, knowledge);
    Object.assign(out, { category: read.category, summary: `the lead wrote: ${words.replace(/\s+/g, ' ').slice(0, 80)}`, confident: read.category !== 'question' && read.category !== 'other' });
    if (!email) out.stopAll = false;
    if (read.category === 'question' && read.faq) {
      out.confident = true;
      out.answer = email ? { subject: 'Re: your question', body: read.faq.answer } : read.faq.answer;
    }
    if ('unanswered_question' in out) out.unanswered_question = read.category === 'question' && !read.faq ? read.question : '';
  } else if (name === 'ai_rep_next_move') {
    const words = tag(user, 'new_reply');
    const read = classify(words, knowledge);
    const moves = format.schema.properties.move.enum;
    const pick = (m) => (moves.includes(m) ? m : 'hand_over');
    out.what_they_want = words.slice(0, 80);
    out.thinking = 'stand-in decision';
    out.facts_supported = true;
    const yes = /yes, let us go ahead/i.exec(words);
    if (yes && moves.includes('close')) Object.assign(out, { move: 'close', agreed_words: yes[0], message: 'Thank you. We will be in touch about the start.' });
    else if (read.category === 'meeting_request') Object.assign(out, { move: pick('offer_meeting'), message: 'Which day and time suit you?' });
    else if (read.category === 'question' && read.faq) Object.assign(out, { move: pick('reply'), message: read.faq.answer });
    else Object.assign(out, { move: 'hand_over' });
    if ('unanswered_question' in out) out.unanswered_question = read.category === 'question' && !read.faq ? read.question : '';
  } else if (name === 'ai_rep_research') {
    Object.assign(out, { guesses: ['Follow-ups may slip when the team is busy'], opener: 'You asked about keeping follow-ups on time. What happens today when a lead does not answer?', points: ['Reminders are set by themselves, which saves the team time'], questions: ['How do you keep track of leads today?', 'Who else decides?'] });
  } else if (name === 'ai_rep_next_contact') {
    const moves = format.schema.properties.move.enum;
    out.move = moves.find((m) => /CALL/.test(m)) || moves.find((m) => /EMAIL/.test(m)) || moves[0];
    out.thinking = 'stand-in: the next planned contact';
  } else if (name === 'ai_rep_slot_choice') {
    out.choice = Number((/\b([1-9])\b/.exec(tag(user, 'lead_reply')) || [])[1] || 0);
  } else if (name === 'ai_rep_call_history') {
    for (const key of Object.keys(out)) if (typeof out[key] === 'string') out[key] = 'We emailed once.';
  }
  return JSON.stringify(out);
}

/* ── one HTTP server: model, Twilio, calling platform ─────────────────── */
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
const readBody = (req) => new Promise((resolve) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts).toString('utf8'))); });
const sid = (prefix) => `${prefix}${crypto.randomBytes(16).toString('hex')}`;

http.createServer(async (req, res) => {
  const raw = await readBody(req);
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (url.pathname.endsWith('/chat/completions')) {
      const body = JSON.parse(raw);
      if (state.modelDown) return json(res, 500, { error: { message: 'stand-in: model down' } });
      const content = answerModel(body);
      state.model.push({ at: new Date().toISOString(), name: body.response_format?.json_schema?.name || null, system: body.messages[0].content, user: body.messages[body.messages.length - 1].content, content });
      return json(res, 200, { id: 'x', object: 'chat.completion', created: 0, model: 'stand-in', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
    }
    if (url.pathname.startsWith('/ext/api.twilio.com') || url.pathname.startsWith('/ext/messaging.twilio.com')) {
      const form = Object.fromEntries(new URLSearchParams(raw));
      if (req.method === 'POST' && /Messages\.json$/.test(url.pathname)) {
        const message = { sid: sid('SM'), status: 'queued', ...form, at: new Date().toISOString() };
        state.twilio.push(message);
        return json(res, 201, { sid: message.sid, status: 'queued' });
      }
      const account = (/Accounts\/(AC[0-9a-f]+)/i.exec(url.pathname) || [])[1] || sid('AC');
      const asked = url.searchParams.get('PhoneNumber');
      return json(res, 200, { sid: account, status: 'active', type: 'Full', incoming_phone_numbers: asked ? [{ phone_number: asked }] : [], senders: [], messages: [] });
    }
    if (url.pathname.startsWith('/voice/')) {
      state.voice.push({ at: new Date().toISOString(), method: req.method, path: url.pathname, body: raw ? JSON.parse(raw) : null });
      if (req.method === 'POST' && url.pathname.endsWith('/calls')) return json(res, 201, { callId: `call_${crypto.randomBytes(6).toString('hex')}`, status: 'DIALING' });
      return json(res, 200, { ok: true, status: 'ok' });
    }
    return json(res, 404, { message: 'stand-in: nothing here' });
  } catch (error) {
    return json(res, 500, { message: error.message });
  }
}).listen(PORT, '127.0.0.1');

/* ── control: what was sent, mail delivery, and the worker's own functions ── */
const app = (name) => require(path.join(SRC, name));
const workers = {
  tick: (now) => app('modules/ai-rep/ai-rep.worker').runTick(now),
  wakeups: (now) => app('modules/ai-rep/ai-rep.worker').runMessageWakeups(now),
  maintenance: (now) => app('modules/ai-rep/ai-rep.worker').runMaintenance(now),
  process: (now, id) => app('modules/ai-rep/ai-rep.engine').processEnrollment(id, now),
  meetings: (now, tenantId) => app('modules/ai-rep/booking/notices').sweepMeetings(now, tenantId ? { tenantId } : undefined),
  reengage: (now) => app('modules/ai-rep/ai-rep.reengage').sweepReengagement(now),
};
http.createServer(async (req, res) => {
  const raw = await readBody(req);
  const body = raw ? JSON.parse(raw) : {};
  try {
    if (req.url === '/state') return json(res, 200, { ...state, inbox: undefined });
    if (req.url === '/model') { state.modelDown = Boolean(body.down); return json(res, 200, {}); }
    if (req.url === '/deliver') {
      // A Date header has whole seconds, and the run reads only what is newer than the last reply it handled: each is later.
      const date = body.date ? new Date(body.date) : new Date(Math.max(Date.now() + 2000, (state.lastDate || 0) + 1000));
      state.lastDate = date.getTime();
      const messageId = `<in-${crypto.randomBytes(8).toString('hex')}@lead.invalid>`;
      const mail = [`Message-ID: ${messageId}`, `Date: ${date.toUTCString()}`, `From: ${body.from}`, `To: ${body.to}`, `Subject: ${body.subject}`,
        ...(body.inReplyTo ? [`In-Reply-To: ${body.inReplyTo}`, `References: ${body.inReplyTo}`] : []), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body.text].join('\r\n');
      (state.inbox[body.to.toLowerCase()] ||= []).push({ uid: ++state.uid, messageId, date, raw: mail });
      return json(res, 200, { messageId });
    }
    if (req.url === '/run') {
      const now = body.now ? new Date(body.now) : new Date();
      return json(res, 200, { result: await workers[body.fn](now, body.arg) ?? null });
    }
    return json(res, 404, {});
  } catch (error) {
    return json(res, 500, { message: error.message, stack: error.stack });
  }
}).listen(Number(process.env.STANDIN_CONTROL_PORT || 3427), '127.0.0.1');
