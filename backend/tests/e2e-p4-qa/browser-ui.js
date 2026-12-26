// E1, E2, E6 and E8 done by hand on the screens, in a third business of their own. Run after browser.js with both servers up:
// node browser-ui.js <work dir>. Signing up, the mailbox and the leads are made through the API; the AI's settings, the
// knowledge, adding a lead, approving and answering are all clicked. The worker is off, so its passes are run by hand.
const fs = require('fs');
const path = require('path');
const PLAYWRIGHT = process.env.PLAYWRIGHT_DIR || '/Users/abhishek/.npm/_npx/e41f203b7505f1fb/node_modules/playwright';
const { chromium } = require(PLAYWRIGHT);
const L = require('./lib');
const { prisma, check, call, must, control, state, run } = L;

const WORK = process.argv[2];
const APP = 'http://localhost:5420';
const SHOTS = path.join(WORK, 'shots');
const RUN = Date.now().toString(36).slice(-5);
const problems = [];
const questions = [];
let phones = 0; // made-up numbers from the range reserved for fiction

async function signup() {
  const email = `owner-c-${RUN}@e2e-qa.invalid`;
  await must(null, 'POST', '/auth/signup/otp/send', { email });
  await new Promise((r) => setTimeout(r, 1500));
  const mail = [...(await state()).sent].reverse().find((m) => m.to.includes(email));
  const otp = (/\b(\d{6})\b/.exec(mail ? mail.text : '') || [])[1];
  await must(null, 'POST', '/auth/signup/otp/verify', { email, otp });
  const auth = await must(null, 'POST', '/auth/register', { email, password: L.PASSWORD, firstName: 'Sam', lastName: 'Screen', tenantName: `Screen Paper ${RUN}` });
  const token = auth.accessToken || auth.tokens?.accessToken || auth.token;
  const user = await prisma.user.findUnique({ where: { email } });
  const employee = await prisma.employee.findFirst({ where: { userId: user.id } });
  const mailbox = `sales-c-${RUN}@e2e-qa.invalid`;
  await must(token, 'POST', '/emails/accounts', {
    address: mailbox,
    smtp: { host: '127.0.0.1', port: 3428, username: mailbox, password: 'stand-in', encryption: 'NONE', senderName: 'Sam', senderEmail: mailbox },
    imap: { host: '127.0.0.1', port: 993, username: mailbox, password: 'stand-in', encryption: 'NONE' },
  });
  await prisma.tenant.update({ where: { id: employee.tenantId }, data: { onboardingCompleted: true } });
  return { email, token, tenantId: employee.tenantId, employeeId: employee.id, mailbox };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const b = await signup();
  const sentTo = async (address) => (await state()).sent.filter((m) => m.to.map((x) => x.toLowerCase()).includes(address));
  const mailsOfBusiness = async () => (await state()).sent.filter((m) => m.to.some((x) => x.endsWith(`-c-${RUN}@lead.invalid`))).length;
  const addLead = async (first) => {
    const email = `${first.toLowerCase()}-c-${RUN}@lead.invalid`;
    const made = await must(b.token, 'POST', '/leads', { firstName: first, lastName: 'Screenperson', email, companyName: `${first} Works`, phone: `+1416555${String(200 + ++phones).padStart(4, '0')}`, assignedToId: b.employeeId });
    return { ...(made.lead || made), email };
  };
  const enrollment = (lead) => prisma.aiRepEnrollment.findFirst({ where: { tenantId: b.tenantId, leadId: lead.id } });
  const step = async (lead, ms = 0) => run('process', new Date(Date.now() + ms), (await enrollment(lead)).id);
  const reply = async (lead, text) => {
    const last = (await sentTo(lead.email)).at(-1);
    await control('deliver', { from: lead.email, to: b.mailbox, subject: `Re: ${last.subject}`, inReplyTo: last.messageId, text });
    const fetched = await call(b.token, 'POST', '/emails/fetch-now', {});
    if (fetched.status >= 300) throw new Error(`fetch-now ${fetched.status}`);
    await step(lead, 60_000);
  };

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell` });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return ['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    const blocked = /^(mailto|tel|sms):/i;
    document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a && blocked.test(a.getAttribute('href'))) e.preventDefault(); }, true);
    const open = window.open.bind(window);
    window.open = (url, ...rest) => (blocked.test(String(url)) ? null : open(url, ...rest));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (e) => problems.push(`page error ${page.url()} :: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console ${page.url()} :: ${m.text().slice(0, 200)}`));
  page.on('requestfailed', (r) => problems.push(`request not made ${r.url().slice(0, 120)} :: ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`));

  const settle = async () => { await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(700); };
  const go = async (url) => { await page.goto(APP + url); await settle(); };
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, `ui-${name}.png`), fullPage: true });
  const tab = async (name) => { await page.getByRole('tab', { name }).first().click(); await settle(); };
  const rep = async (name) => { await go('/ai/sales-rep'); if (name) await tab(name); };
  /** A question asked before something is switched on is answered with "go ahead", and noted. */
  const answerQuestion = async () => {
    const box = page.locator('[role=alertdialog], [role=dialog]').last();
    if (!(await box.isVisible().catch(() => false))) return;
    questions.push((await box.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await box.getByRole('button').filter({ hasNotText: /cancel|keep|not now|^no\b|close|stay/i }).last().click();
    await settle();
  };
  const toggle = async (label) => {
    await page.getByRole('switch', { name: label }).or(page.getByRole('checkbox', { name: label })).or(page.getByRole('button', { name: label })).first().click();
    await settle();
    await answerQuestion();
  };
  /** Approve first also holds the answers the AI writes: the one waiting is read and sent from the Approvals tab. */
  const approveAnswer = async (lead, shotName) => {
    await rep('Approvals');
    await shot(shotName);
    const before = (await sentTo(lead.email)).length;
    await page.getByRole('button', { name: 'Approve and send' }).first().click();
    await settle();
    await step(lead, 120_000);
    return (await sentTo(lead.email)).slice(before);
  };
  const saved = () => prisma.aiRepSettings.findFirst({ where: { tenantId: b.tenantId } });
  async function part(id, name, fn) {
    try { await fn(); } catch (error) { check(id, `${name}: the step ran to its end`, false, error.message.slice(0, 400)); await shot(`failed-${id}`).catch(() => {}); }
  }

  await go('/login');
  await page.fill('input[type=email]', b.email);
  await page.fill('input[type=password]', L.PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForTimeout(3500);
  check('E1', 'the owner signs in', !page.url().includes('/login'), page.url());
  // One session per account: signing in here ended the sign-up token, so the browser's own is used from now on.
  b.token = await page.evaluate(() => localStorage.getItem('accessToken') || sessionStorage.getItem('accessToken'));

  let ada;
  await part('E1', 'knowledge, switch on, add, approve', async () => {
    await rep('Knowledge');
    await page.getByLabel('Pitch', { exact: false }).fill('We build a CRM that keeps follow-ups on time.');
    await page.getByLabel(/What should the lead do next/).fill('a short call');
    await page.getByRole('button', { name: /Add (a )?product/ }).click();
    await page.getByLabel('Product 1 name').fill('Northwind CRM');
    await page.getByLabel('Product 1 description').fill('a CRM for small sales teams');
    await page.getByRole('button', { name: 'Add question' }).click();
    await page.getByLabel('Question 1', { exact: true }).fill('Is there a free trial?');
    await page.getByLabel('Answer 1', { exact: true }).fill('Yes, there is a 14 day free trial.');
    await page.getByRole('button', { name: 'Save knowledge' }).click();
    await settle();
    await shot('e1-knowledge-saved');
    check('E1', 'knowledge typed on the screen is saved', (await saved())?.knowledge?.pitch?.startsWith('We build'));
    await rep('Settings');
    await page.getByLabel('Sending starts').fill('00:00');
    await page.getByLabel('Sending ends').fill('23:59');
    for (const day of ['Sun', 'Sat']) {
      const button = page.getByRole('button', { name: day, exact: false }).or(page.getByRole('checkbox', { name: day })).first();
      if (await button.count()) await button.click();
    }
    await page.getByLabel('Most emails per lead per day').fill('10');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await settle();
    await toggle('Switch AI Sales Rep on or off');
    // Off by default: needed for E2, where the unknown question has to show up to be answered.
    await toggle('Collect unanswered questions');
    await shot('e1-settings-on');
    const settings = await saved();
    check('E1', 'switched on from the screen, approve first', settings.enabled === true && settings.mode === 'APPROVE_FIRST', { enabled: settings.enabled, mode: settings.mode, days: settings.sendDays });
    check('E1', 'sending every day of the week is saved', settings.sendDays.length === 7, settings.sendDays);
    ada = await addLead('Ada');
    await go(`/leads/${ada.id}`);
    await toggle('AI Sales Rep for this lead');
    check('E1', 'the lead is added from its page', Boolean(await enrollment(ada)));
    await step(ada);
    check('E1', 'a draft waits and nothing is sent', (await enrollment(ada)).status === 'PENDING_APPROVAL' && (await sentTo(ada.email)).length === 0, (await enrollment(ada)).status);
    await rep('Approvals');
    await shot('e1-approvals');
    await page.getByRole('button', { name: 'Approve and send' }).first().click();
    await settle();
    await step(ada);
    await run('tick', new Date());
    const mails = await sentTo(ada.email);
    check('E1', 'approved on the screen: sent exactly once', mails.length === 1, mails.length);
    check('E1', 'the email has the unsubscribe line', /Don.t want these emails\?/.test(mails[0]?.text || ''));
    await shot('e1-approved');
  });

  await part('E2', 'a known question, an unknown one, the answer', async () => {
    await reply(ada, 'Is there a free trial?');
    const first = await approveAnswer(ada, 'e2-answer-to-approve');
    check('E2', 'the known question is answered, after approval on screen, once', first.length === 1 && /14 day free trial/.test(first[0].text), first.map((m) => m.text.slice(0, 200)));
    await reply(ada, 'Can it connect with Ledgerline accounting?');
    check('E2', 'the unknown question goes to a person', (await enrollment(ada)).status === 'WAITING_HUMAN', (await enrollment(ada)).status);
    await rep('Knowledge');
    await shot('e2-gap');
    await page.getByRole('button', { name: /^Answer: .*Ledgerline/ }).click();
    await page.getByRole('dialog').locator('textarea').fill('Yes, it connects with Ledgerline through our import tool.');
    await page.getByRole('button', { name: 'Save answer' }).click();
    await settle();
    await shot('e2-answered');
    check('E2', 'the answer joins the common questions', JSON.stringify((await saved()).knowledge.faqs).includes('import tool'));
    const bea = await addLead('Bea');
    await go(`/leads/${bea.id}`);
    await toggle('AI Sales Rep for this lead');
    await step(bea);
    await rep('Approvals');
    await page.getByRole('button', { name: 'Approve and send' }).first().click();
    await settle();
    await step(bea);
    await reply(bea, 'Can it connect with Ledgerline accounting?');
    const next = await approveAnswer(bea, 'e2-next-lead-answer');
    check('E2', 'the next lead gets the answer the owner wrote', next.length === 1 && /import tool/.test(next[0].text), next.map((m) => m.text.slice(0, 200)));
  });

  await part('E6', 'the switches', async () => {
    await rep('Settings');
    for (const [label, field] of [['Write again to quiet leads', 'reengageEnabled'], ['Recognise replies from other addresses', 'threadMatchEnabled'], ['Allow personal email addresses', 'allowPersonalEmails'], ['Assign new leads automatically', 'autoAssignNewLeads'], ['Collect unanswered questions', 'knowledgeGapsEnabled']]) {
      const before = (await saved())[field];
      await toggle(label);
      check('E6', `"${label}" changes and is saved`, (await saved())[field] !== before, { before, after: (await saved())[field] });
    }
    await shot('e6-switches');
    await toggle('Assign new leads automatically');
  });

  await part('E8', 'switched off', async () => {
    const cat = await addLead('Cat');
    await go(`/leads/${cat.id}`);
    await toggle('AI Sales Rep for this lead');
    await step(cat);
    await rep('Approvals');
    await page.getByRole('button', { name: 'Approve and send' }).first().waitFor();
    await rep('Settings');
    await toggle('Switch AI Sales Rep on or off');
    check('E8', 'switched off from the screen', (await saved()).enabled === false);
    const before = await mailsOfBusiness();
    await step(cat);
    await run('tick', new Date(Date.now() + 3 * 86_400_000));
    await step(ada, 3 * 86_400_000);
    check('E8', 'with the AI Sales Rep off nothing is sent', (await mailsOfBusiness()) === before, { before, after: await mailsOfBusiness() });
    await rep('Overview');
    await shot('e8-off-overview');
  });

  console.log(questions.length ? `QUESTIONS ANSWERED\n${questions.join('\n')}` : 'no question was asked before any switch');
  console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : 'no page errors, console errors or HTTP errors');
  console.log(`SUMMARY ${L.results.filter((r) => r.ok).length} pass, ${L.results.filter((r) => !r.ok).length} fail`);
  await browser.close();
  await prisma.$disconnect();
})();
