// The screen changes made after the first browser run, with their real dialogs: the three switches that ask first, no Create
// on AI Sales Rep and Meeting Booking, the unsaved question on Hours and link, the tables on a phone, and what "Approve
// first" holds. Run after e2e.js (both servers up): node browser-added.js <work dir>. ONLY=A,B,C,D,E picks parts.
const fs = require('fs');
const path = require('path');
const PLAYWRIGHT = process.env.PLAYWRIGHT_DIR || '/Users/abhishek/.npm/_npx/e41f203b7505f1fb/node_modules/playwright';
const { chromium } = require(PLAYWRIGHT);
const L = require('./lib');
const { prisma, check, call, must, control, state, run } = L;

const WORK = process.argv[2];
const APP = 'http://localhost:5420';
const SHOTS = path.join(WORK, 'shots-added');
const RUN = Date.now().toString(36).slice(-5);
const DAY = 86_400_000;
const problems = [];
const notes = [];
let phones = 0; // made-up numbers from the range reserved for fiction

async function signup() {
  const email = `owner-d-${RUN}@e2e-qa.invalid`;
  await must(null, 'POST', '/auth/signup/otp/send', { email });
  await new Promise((r) => setTimeout(r, 1500));
  const mail = [...(await state()).sent].reverse().find((m) => m.to.includes(email));
  const otp = (/\b(\d{6})\b/.exec(mail ? mail.text : '') || [])[1];
  await must(null, 'POST', '/auth/signup/otp/verify', { email, otp });
  const auth = await must(null, 'POST', '/auth/register', { email, password: L.PASSWORD, firstName: 'Sam', lastName: 'Added', tenantName: `Added Paper ${RUN}` });
  const token = auth.accessToken || auth.tokens?.accessToken || auth.token;
  const user = await prisma.user.findUnique({ where: { email } });
  const employee = await prisma.employee.findFirst({ where: { userId: user.id } });
  const mailbox = `sales-d-${RUN}@e2e-qa.invalid`;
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
  const ids = JSON.parse(fs.readFileSync(L.idsFile(WORK)));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell` });

  async function open(email, width = 1440) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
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
    const writes = [];
    page.on('request', (r) => r.method() !== 'GET' && r.method() !== 'OPTIONS' && r.url().includes('/api/v1/') && !/\/auth\//.test(r.url()) && writes.push({ method: r.method(), url: r.url().split('/api/v1')[1], body: r.postData() }));
    page.on('pageerror', (e) => problems.push(`page error ${page.url()} :: ${e.message.slice(0, 200)}`));
    page.on('console', (m) => m.type() === 'error' && !/ERR_FAILED/.test(m.text()) && problems.push(`console ${page.url()} :: ${m.text().slice(0, 200)}`));
    page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`));
    const settle = async () => { await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(700); };
    const go = async (url) => { await page.goto(APP + url); await settle(); };
    const shot = (name, full = true) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });
    const tab = async (name) => { await page.getByRole('tab', { name }).first().click(); await settle(); };
    await go('/login');
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', L.PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForTimeout(3500);
    const token = await page.evaluate(() => localStorage.getItem('accessToken') || sessionStorage.getItem('accessToken'));
    return { context, page, writes, settle, go, shot, tab, token };
  }
  async function part(id, name, fn) {
    if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) return;
    try { await fn(); } catch (error) { check(id, `${name}: the step ran to its end`, false, error.message.slice(0, 500)); }
  }

  const b = await signup();
  const d = await open(b.email);
  b.token = d.token;
  const { page } = d;
  const settings = () => prisma.aiRepSettings.findFirst({ where: { tenantId: b.tenantId } });
  await must(b.token, 'PUT', '/ai-rep/settings', {
    knowledge: { pitch: 'We build a CRM that keeps follow-ups on time', callToAction: 'a short call', products: [{ name: 'Northwind CRM', description: 'a CRM for small teams' }], faqs: [{ question: 'Is there a free trial?', answer: 'Yes, there is a 14 day free trial.' }] },
    mode: 'APPROVE_FIRST', quietStart: '00:00', quietEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6], maxPerLeadPerDay: 10,
  });

  await part('A', 'the switches that ask first', async () => {
    await d.go('/ai/sales-rep');
    await d.tab('Settings');
    await d.shot('a-settings-approve-first');
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    notes.push(`MODE HINT: ${(/Approve first: you approve.*?goes by itself\./.exec(body) || ['(not found)'])[0]}`);
    const box = page.getByRole('alertdialog');
    for (const [label, key, slug] of [['Assign new leads automatically', 'autoAssignNewLeads', 'assign'], ['Allow personal email addresses', 'allowPersonalEmails', 'personal'], ['Write again to quiet leads', 'reengageEnabled', 'quiet']]) {
      const control = page.getByRole('switch', { name: label });
      const on = async () => (await control.getAttribute('aria-checked')) === 'true';
      const before = await settings();
      for (const how of ['the Cancel button', 'Escape']) {
        d.writes.length = 0;
        await control.click();
        await box.waitFor();
        if (how === 'Escape') await page.keyboard.press('Escape');
        else {
          await page.waitForTimeout(600); // the dialog fades in
          await d.shot(`a-ask-${slug}`, false);
          notes.push(`QUESTION (${label}): ${(await box.innerText()).replace(/\s+/g, ' ')}`);
          await box.getByRole('button', { name: 'Cancel' }).click();
        }
        await d.settle();
        check('A', `${label}: ${how} sends nothing and leaves it off`, !d.writes.length && !(await on()) && (await settings())[key] === false, { writes: d.writes, on: await on() });
      }
      d.writes.length = 0;
      await control.focus();
      await page.keyboard.press('Space');
      await box.waitFor();
      await box.getByRole('button', { name: 'Turn on' }).click();
      await d.settle();
      const after = await settings();
      const changed = Object.keys(after).filter((k) => k !== 'updatedAt' && JSON.stringify(after[k]) !== JSON.stringify(before[k]));
      check('A', `${label}: "Turn on" saves only that setting`, d.writes.length === 1 && d.writes[0].body === JSON.stringify({ [key]: true }) && changed.join() === key && (await on()), { writes: d.writes, changed });
      check('A', `${label}: keyboard focus returns to the switch`, await control.evaluate((el) => el === document.activeElement));
      d.writes.length = 0;
      await control.click();
      await d.settle();
      check('A', `${label}: turning off asks nothing and saves`, !(await box.count()) && d.writes.length === 1 && d.writes[0].body === JSON.stringify({ [key]: false }) && (await settings())[key] === false, { writes: d.writes });
    }
  });

  await part('B', 'no Create button and no shortcut', async () => {
    const createButtons = () => page.getByRole('button', { name: /^(create|add lead|new)\b/i }).filter({ visible: true }).allInnerTexts();
    const overlays = () => page.locator('[role=dialog], [role=alertdialog], [role=menu]').filter({ visible: true }).count();
    const snapshot = async () => JSON.stringify([await settings(), await prisma.lead.count({ where: { tenantId: b.tenantId } })]);
    for (const [url, tabs] of [['/ai/sales-rep', ['Overview', 'Leads', 'Approvals', 'Knowledge', 'Results', 'Settings']], ['/booking-pages', ['Upcoming', 'Past', 'Hours and link']]]) {
      for (const name of tabs) {
        await d.go(url);
        await d.tab(name);
        const found = await createButtons();
        const before = await snapshot();
        const where = page.url();
        d.writes.length = 0;
        for (const keys of ['Meta+n', 'Control+n']) { await page.locator('body').click({ position: { x: 5, y: 600 } }); await page.keyboard.press(keys); await page.waitForTimeout(700); }
        check('B', `${url} ${name}: no Create button; Cmd+N and Ctrl+N change nothing`, !found.length && !d.writes.length && !(await overlays()) && page.url() === where && (await snapshot()) === before, { found, writes: d.writes, url: page.url() });
      }
    }
    await d.go('/ai/sales-rep');
    await d.shot('b-sales-rep-header', false);
    await page.setViewportSize({ width: 375, height: 800 });
    for (const url of ['/ai/sales-rep', '/booking-pages']) {
      await d.go(url);
      await d.shot(`b-375${url.replace(/\//g, '-')}`, false);
      check('B', `${url} at 375 px: no Create button`, !(await createButtons()).length && !(await page.getByRole('button', { name: /^create$/i }).filter({ visible: true }).count()), await createButtons());
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const keys of ['button', 'Meta+n', 'Control+n']) {
      await d.go('/leads');
      const before = await overlays();
      const where = page.url();
      if (keys === 'button') {
        const found = await createButtons();
        check('B', 'Leads still has its Add Lead button', found.length > 0, found);
        await page.getByRole('button', { name: /add lead/i }).first().click();
      } else await page.keyboard.press(keys);
      await d.settle();
      await d.shot(`b-leads-${keys.replace('+', '-')}`, false);
      check('B', `Leads: ${keys} opens the new lead form`, (await overlays()) > before || page.url() !== where, { url: page.url() });
    }
  });

  await part('C', 'unsaved Hours and link', async () => {
    const box = page.getByRole('alertdialog');
    const leave = async () => { await page.locator('a[href="/leads"]').filter({ visible: true }).first().click(); await page.waitForTimeout(900); };
    const openForm = async () => { await d.go('/booking-pages'); await d.tab('Hours and link'); };
    const name = () => page.getByLabel('Meeting name');
    await openForm();
    const stored = await name().inputValue();
    await leave();
    check('C', 'with nothing typed, leaving asks nothing', !(await box.count()) && page.url().endsWith('/leads'), page.url());
    await openForm();
    await name().fill('Typed and not saved');
    d.writes.length = 0;
    await leave();
    await d.shot('c-unsaved-question', false);
    check('C', 'the sidebar asks before leaving', (await box.count()) === 1 && new URL(page.url()).pathname === '/booking-pages', page.url());
    notes.push(`QUESTION (unsaved): ${(await box.innerText()).replace(/\s+/g, ' ')}`);
    await box.getByRole('button', { name: 'Keep editing' }).click();
    await page.waitForTimeout(700);
    check('C', '"Keep editing" stays, with the typing kept', new URL(page.url()).pathname === '/booking-pages' && (await name().inputValue()) === 'Typed and not saved', { url: page.url() });
    await leave();
    await box.getByRole('button', { name: 'Leave without saving' }).click();
    await d.settle();
    check('C', '"Leave without saving" goes to Leads', page.url().endsWith('/leads'), page.url());
    await openForm();
    check('C', 'nothing was saved', !d.writes.length && (await name().inputValue()) === stored, { writes: d.writes, value: await name().inputValue() });
    await name().fill('Another');
    await name().fill(stored);
    await leave();
    check('C', 'typed and put back as it was: leaving asks nothing', !(await box.count()) && page.url().endsWith('/leads'), page.url());
  });

  await part('E', 'what Approve first holds', async () => {
    await must(b.token, 'PUT', '/ai-rep/booking/availability', { enabled: true });
    await must(b.token, 'PUT', '/ai-rep/settings', { enabled: true, bookingEnabled: true });
    const sentTo = async (address) => (await state()).sent.filter((m) => m.to.map((x) => x.toLowerCase()).includes(address));
    const start = async (first) => {
      const email = `${first.toLowerCase()}-d-${RUN}@lead.invalid`;
      const made = await must(b.token, 'POST', '/leads', { firstName: first, lastName: 'Testperson', email, companyName: `${first} Works`, phone: `+1416555${String(300 + ++phones).padStart(4, '0')}`, assignedToId: b.employeeId });
      const lead = { ...(made.lead || made), email };
      await must(b.token, 'POST', '/ai-rep/enrollments', { leadIds: [lead.id] });
      const row = () => prisma.aiRepEnrollment.findFirst({ where: { tenantId: b.tenantId, leadId: lead.id } });
      const step = async (ms = 0) => run('process', new Date(Date.now() + ms), (await row()).id);
      await step();
      const held = (await row()).status === 'PENDING_APPROVAL' && !(await sentTo(email)).length;
      await must(b.token, 'POST', `/ai-rep/enrollments/${(await row()).id}/approve`, {});
      await step();
      return { lead, row, step, held };
    };
    const reply = async (l, text) => {
      const last = (await sentTo(l.lead.email)).at(-1);
      await control('deliver', { from: l.lead.email, to: b.mailbox, subject: `Re: ${last.subject}`, inReplyTo: last.messageId, text });
      await call(b.token, 'POST', '/emails/fetch-now', {});
      await l.step(60_000);
    };
    const quiet = await start('Una');
    check('E', 'the first email waits for approval', quiet.held);
    await quiet.step(10 * DAY);
    check('E', 'a planned follow-up goes without asking', (await sentTo(quiet.lead.email)).length === 2 && (await quiet.row()).status !== 'PENDING_APPROVAL', { sent: (await sentTo(quiet.lead.email)).length, status: (await quiet.row()).status });
    const asker = await start('Vic');
    await reply(asker, 'Is there a free trial?');
    check('E', 'an answer to an email question waits for approval', (await sentTo(asker.lead.email)).length === 1 && Boolean((await asker.row()).pendingDraft), { sent: (await sentTo(asker.lead.email)).length });
    const meeter = await start('Wes');
    await reply(meeter, 'Can we meet next week?');
    const mails = await sentTo(meeter.lead.email);
    notes.push(`MEETING REQUEST in Approve first: emails to the lead ${mails.length} (first + ${mails.length - 1}), run status ${(await meeter.row()).status}, draft held ${Boolean((await meeter.row()).pendingDraft)}; last email: ${mails.at(-1).text.replace(/\s+/g, ' ').slice(0, 260)}`);
  });
  await d.context.close();

  await part('D', 'the tables on a phone', async () => {
    const a = await open(ids.a.email, 375);
    for (const name of ['Results', 'Leads']) {
      await a.go('/ai/sales-rep');
      await a.tab(name);
      await a.shot(`d-375-${name}`);
      const tables = await a.page.locator('table').filter({ visible: true }).evaluateAll((list) => list.map((table) => {
        const card = table.closest('[data-testid], .card, section') || table.parentElement;
        const wrap = table.parentElement;
        const cells = [...table.querySelectorAll('td')].filter((td) => td.innerText.trim() || td.querySelector('button'));
        const off = cells.filter((td) => {
          const r = td.getBoundingClientRect();
          const inside = [...td.querySelectorAll('*')].every((el) => { const e = el.getBoundingClientRect(); return !e.width || (e.left >= -1 && e.right <= window.innerWidth + 1); });
          return !r.width || r.left < -1 || r.right > window.innerWidth + 1 || td.scrollWidth > td.clientWidth + 1 || !inside;
        });
        const unlabelled = cells.filter((td) => td.dataset.label && !getComputedStyle(td, '::before').content.includes(td.dataset.label));
        return { title: (card.querySelector('h1, h2, h3, .card-title')?.innerText || table.innerText.slice(0, 30)).replace(/\s+/g, ' '), stacked: table.classList.contains('ai-rep-stack'), cells: cells.length, off: off.map((td) => td.innerText.slice(0, 40)), unlabelled: unlabelled.length, sideways: wrap.scrollWidth - wrap.clientWidth, rows: table.querySelectorAll('tbody tr').length };
      }));
      for (const t of tables) check('D', `${name}: "${t.title}" (${t.rows} rows, ${t.cells} cells, ${t.stacked ? 'stacked' : 'plain'}) has nothing hidden at 375 px`, !t.off.length && t.sideways <= 1 && !t.unlabelled, t);
      notes.push(`${name} at 375: ${tables.length} tables, ${tables.filter((t) => t.stacked).length} stacked`);
    }
    await a.context.close();
  });

  console.log(notes.join('\n'));
  console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : 'no page errors, console errors (besides the blocked fonts) or HTTP errors');
  console.log(`SUMMARY ${L.results.filter((r) => r.ok).length} pass, ${L.results.filter((r) => !r.ok).length} fail`);
  await browser.close();
  await prisma.$disconnect();
})();
