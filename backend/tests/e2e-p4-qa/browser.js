// The screen part of E1-E8, after "node e2e.js <work>" has filled the database. Headless Chromium; nothing outside this
// machine is loaded and mailto:, tel: and sms: links never open. usage: node browser.js <work dir>
const fs = require('fs');
const path = require('path');
const PLAYWRIGHT = process.env.PLAYWRIGHT_DIR || '/Users/abhishek/.npm/_npx/e41f203b7505f1fb/node_modules/playwright';
const { chromium } = require(PLAYWRIGHT);
const L = require('./lib');
const { prisma, check } = L;

const WORK = process.argv[2];
const APP = 'http://localhost:5420';
const SHOTS = path.join(WORK, 'shots');
const ids = JSON.parse(fs.readFileSync(L.idsFile(WORK)));
const report = JSON.parse(fs.readFileSync(path.join(WORK, 'report.json')));
const problems = [];
const guestTag = `${Date.now().toString(36)}`;

async function open(browser, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, acceptDownloads: true, reducedMotion: 'reduce' });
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
  page.on('pageerror', (e) => problems.push(`page error ${page.url()} :: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console ${page.url()} :: ${m.text().slice(0, 200)}`));
  page.on('response', (r) => r.status() >= 500 && problems.push(`HTTP ${r.status()} ${r.url()}`));
  return { context, page };
}
const settle = async (page) => { await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(700); };
const go = async (page, url) => { await page.goto(APP + url); await settle(page); };
const text = async (page) => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
const tab = async (page, name) => {
  const found = page.getByRole('tab', { name, exact: false });
  await ((await found.count()) ? found.first() : page.getByText(name, { exact: true }).first()).click();
  await settle(page);
};
async function signIn(page, email) {
  await go(page, '/login');
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', L.PASSWORD);
  const box = page.locator('[role=checkbox], input[type=checkbox]').first();
  if (await box.count()) await box.click().catch(() => {});
  await page.click('button[type=submit]');
  await page.waitForTimeout(3500);
}
const leadId = async (tenantId, first) => (await prisma.lead.findFirst({ where: { tenantId, firstName: first }, orderBy: { createdAt: 'desc' } }))?.id;
/** One screen part; a step that cannot find its control is reported and the rest still runs. */
async function part(id, name, fn) {
  if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) return;
  try { await fn(); } catch (error) { check(id, `${name}: the step ran to its end`, false, error.message.slice(0, 300)); }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { executablePath: `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell` });
  const { page } = await open(browser);
  const t = ids.a.tenantId;
  // The throwaway businesses have not been through the setup wizard, which would otherwise cover every page.
  await prisma.tenant.updateMany({ where: { id: { in: [ids.a.tenantId, ids.b.tenantId] } }, data: { onboardingCompleted: true } });
  await signIn(page, ids.a.email);
  check('E1', 'the owner signs in', !page.url().includes('/login'), page.url());

  await part('E1', 'the AI Sales Rep page', async () => {
    await go(page, '/ai/sales-rep');
    await shot(page, 'e1-overview');
    await tab(page, 'Settings');
    await shot(page, 'e1-settings');
    await go(page, `/leads/${await leadId(t, 'Ada')}`);
    await shot(page, 'e1-lead-ada');
    check('E1', 'the lead page shows the email the AI sent', /Quick idea|AI Sales Rep sent email/i.test(await text(page)));
  });
  await part('E2', 'the knowledge tab', async () => {
    await go(page, '/ai/sales-rep');
    await tab(page, 'Knowledge');
    await shot(page, 'e2-knowledge');
    const body = await text(page);
    const faq = await page.locator('input, textarea').evaluateAll((list) => list.map((el) => el.value).join(' | '));
    check('E2', 'the answered question is now among the FAQs', /Ledgerline/.test(body + faq));
    await go(page, `/leads/${await leadId(t, 'Cal')}`);
    await shot(page, 'e2-lead-cal');
    check('E2', 'the lead who asked shows as waiting for a person', /handed|waiting/i.test(await text(page)));
  });
  await part('E4', 'calls on the screens', async () => {
    for (const first of ['Fay', 'Hal', 'Ivy', 'Jon']) {
      await go(page, `/leads/${await leadId(t, first)}`);
      await shot(page, `e4-lead-${first}`);
      check('E4', `${first}: the lead page shows the call`, /call/i.test(await text(page)));
    }
  });
  await part('E5', 'the conversations', async () => {
    for (const first of ['Kim', 'Lou']) {
      await go(page, `/leads/${await leadId(t, first)}`);
      await shot(page, `e5-lead-${first}`);
      check('E5', `${first}: the message, the answer and the stop show on the lead page`, /free trial/i.test(await text(page)) && /STOP|unsubscri|opted out/i.test(await text(page)));
    }
  });
  await part('E6', 're-engagement on the screens', async () => {
    await go(page, `/leads/${await leadId(t, 'Mia')}`);
    await shot(page, 'e6-lead-mia');
    check('E6', 'the lead page says it was written to again', /again|quiet period|re-engag/i.test(await text(page)));
    await go(page, `/leads/${await leadId(t, 'Ned')}`);
    await shot(page, 'e6-lead-ned');
  });
  await part('E7', 'the Results tab', async () => {
    await go(page, '/ai/sales-rep');
    await tab(page, 'Results');
    await shot(page, 'e7-results');
    const body = await text(page);
    for (const stage of report.results.funnel.stages) check('E7', `Results shows "${stage.label}" with ${stage.count}`, new RegExp(`${stage.label}\\D{0,40}${stage.count}\\b|\\b${stage.count}\\D{0,40}${stage.label}`, 'i').test(body));
    // The other cards, against the figures checked by hand in e2e.js.
    for (const shown of ['Leads enrolled 13', 'Replied or answered 9', 'Meetings booked 1', 'Actions the AI took 29', 'Sent 14', '4 automatic replies', 'Reply rate 44.4%', 'Placed 4', 'Answer rate 75%', 'Email 9 1 11.1%', 'Call 4 0 0%', 'SMS 0 1 Not measured', 'WhatsApp 0 1 Not measured', 'Emails written and sent 14', 'Calls placed 5', 'Emails sent 18 emails', 'Call minutes 4.5 minutes']) {
      check('E7', `a card shows "${shown}"`, body.toLowerCase().includes(shown.toLowerCase()));
    }
    const download = page.waitForEvent('download', { timeout: 8000 });
    await page.getByRole('button', { name: /csv|export/i }).first().click();
    const csv = fs.readFileSync(await (await download).path(), 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(WORK, 'downloaded.csv'), csv);
    // E7 runs before the guest of E3 adds a meeting, so the whole file is compared, line by line.
    const lines = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd().split('\n');
    const got = lines(csv);
    const want = lines(fs.readFileSync(path.join(WORK, 'report.csv'), 'utf8'));
    const differ = [];
    for (let i = 0; i < Math.max(got.length, want.length); i++) if (got[i] !== want[i]) differ.push({ line: i + 1, downloaded: got[i], report: want[i] });
    check('E7', `the downloaded CSV matches the report line by line (${got.length} lines)`, !differ.length, differ.slice(0, 5));
    // And against the figures of the report themselves, not only the CSV text built from them.
    const r = report.results;
    const row = (title, first) => { const at = got.indexOf(title); return got.slice(at + 2).slice(0, got.slice(at + 2).indexOf('')).map((l) => l.split(',')).find((c) => first === undefined || c[0] === first) || []; };
    const same = (name, cells, values) => check('E7', `CSV ${name} holds the report's figures`, values.every((v, i) => String(cells[i]) === String(v ?? 'not measured')), { cells, values });
    for (const s of r.funnel.stages) same(`funnel ${s.label}`, row('Funnel', s.label).slice(1, 2), [s.count]);
    for (const o of r.optOuts) same(`opt-outs ${o.channel}`, row('Opt-outs', o.channel).slice(1, 3), [o.contacted, o.optedOut]);
    same('meetings', row('Meetings'), [r.meetings.booked, r.meetings.cancelled, r.meetings.bookedOnCalls]);
  });
  await part('E7', 'every card at 375 and 768 px', async () => {
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 900 });
      for (const name of ['Overview', 'Results', 'Knowledge', 'Settings']) {
        await go(page, '/ai/sales-rep');
        if (name !== 'Overview') await tab(page, name);
        await shot(page, `w${width}-${name}`);
        check('E7', `${name} at ${width} px: no sideways scroll`, (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  await part('E3', 'the public booking page', async () => {
    const guest = await open(browser, 390);
    await go(guest.page, ids.links.booking);
    await shot(guest.page, 'e3-book');
    // The first time offered, then the form.
    await guest.page.getByRole('button', { name: /\d{1,2}:\d{2}/ }).first().click();
    await settle(guest.page);
    await guest.page.getByLabel(/name/i).first().fill('Pat Visitor');
    await guest.page.getByLabel(/e-?mail/i).first().fill(`pat-${guestTag}@lead.invalid`);
    await shot(guest.page, 'e3-form');
    await guest.page.getByRole('button', { name: /book|confirm/i }).last().click();
    await settle(guest.page);
    const meeting = await prisma.aiRepMeeting.findFirst({ where: { tenantId: t, guestEmail: `pat-${guestTag}@lead.invalid` } });
    check('E3', 'a guest books on the public page (375-390 px)', meeting?.status === 'BOOKED', meeting?.status);
    await shot(guest.page, 'e3-booked');
    await go(guest.page, `/book/manage/${meeting.manageToken}`);
    const download = guest.page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
    await guest.page.getByText(/add (it )?to (your )?calendar|\.ics|calendar file/i).first().click();
    const file = await download;
    const ics = file ? fs.readFileSync(await file.path(), 'utf8') : '';
    check('E3', 'the manage page downloads the .ics file', ics.includes('BEGIN:VEVENT'), Boolean(file));
    await guest.page.getByRole('button', { name: 'Pick another time' }).first().click();
    await settle(guest.page);
    await guest.page.getByRole('button', { name: /\d{1,2}:\d{2}/ }).nth(2).click();
    await settle(guest.page);
    const confirmMove = guest.page.getByRole('button', { name: /^Move to/ }).last();
    if (await confirmMove.count()) await confirmMove.click();
    await settle(guest.page);
    const moved = await prisma.aiRepMeeting.findUnique({ where: { id: meeting.id } });
    check('E3', 'the guest moves it on the page', moved.startsAt.getTime() !== meeting.startsAt.getTime(), moved.startsAt);
    await shot(guest.page, 'e3-moved');
    await guest.page.getByRole('button', { name: 'Cancel meeting' }).click();
    await settle(guest.page);
    const sure = guest.page.getByRole('button', { name: 'Yes, cancel it' });
    if (await sure.count()) await sure.click().catch(() => {});
    await settle(guest.page);
    check('E3', 'the guest cancels it on the page', (await prisma.aiRepMeeting.findUnique({ where: { id: meeting.id } })).status === 'CANCELLED');
    await shot(guest.page, 'e3-cancelled');
    await guest.context.close();
  });
  await part('E8', 'the second business', async () => {
    const other = await open(browser);
    await signIn(other.page, ids.b.email);
    const theirs = await leadId(t, 'Cal');
    for (const url of ['/ai/sales-rep', '/leads', `/leads/${theirs}`]) {
      await go(other.page, url);
      const body = await text(other.page);
      check('E8', `${url.replace(theirs, ':id of the first business')}: nothing of the first business`, !body.includes(`-a-${ids.run}@`) && !/Cal Testperson/.test(body));
    }
    await shot(other.page, 'e8-other');
    await go(other.page, '/ai/sales-rep');
    await tab(other.page, 'Settings');
    await shot(other.page, 'e8-off');
    await other.context.close();
  });

  console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : 'no page errors, console errors or server errors');
  console.log(`SUMMARY ${L.results.filter((r) => r.ok).length} pass, ${L.results.filter((r) => !r.ok).length} fail; screenshots in ${SHOTS}`);
  await browser.close();
  await prisma.$disconnect();
})();
