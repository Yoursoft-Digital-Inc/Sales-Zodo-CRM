// From lead to client on the real screens: the switches are clicked in Settings, a lead is researched and emailed, writes a
// yes, and becomes a client. Both servers up first (run-server.sh, run-frontend.sh), then: node lead-to-client.js <work dir>.
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_DIR || '/Users/abhishek/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');
const L = require('./lib');
const { prisma, check, call, must, control, state, run } = L;
const SHOTS = path.join(process.argv[2], 'shots');
const APP = 'http://localhost:5420';
const RUN = Date.now().toString(36).slice(-5);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const email = `owner-l-${RUN}@e2e-qa.invalid`;
  await must(null, 'POST', '/auth/signup/otp/send', { email });
  await new Promise((r) => setTimeout(r, 1500));
  const mail = [...(await state()).sent].reverse().find((m) => m.to.includes(email));
  await must(null, 'POST', '/auth/signup/otp/verify', { email, otp: (/\b(\d{6})\b/.exec(mail.text) || [])[1] });
  const auth = await must(null, 'POST', '/auth/register', { email, password: L.PASSWORD, firstName: 'Sam', lastName: 'Client', tenantName: `Client Paper ${RUN}` });
  const token = auth.accessToken || auth.tokens?.accessToken || auth.token;
  const user = await prisma.user.findUnique({ where: { email } });
  const employee = await prisma.employee.findFirst({ where: { userId: user.id } });
  const tenantId = employee.tenantId;
  const mailbox = `sales-l-${RUN}@e2e-qa.invalid`;
  await must(token, 'POST', '/emails/accounts', { address: mailbox, smtp: { host: '127.0.0.1', port: 3428, username: mailbox, password: 'stand-in', encryption: 'NONE', senderName: 'Sam', senderEmail: mailbox }, imap: { host: '127.0.0.1', port: 993, username: mailbox, password: 'stand-in', encryption: 'NONE' } });
  await prisma.tenant.update({ where: { id: tenantId }, data: { onboardingCompleted: true } });
  await must(token, 'PUT', '/ai-rep/settings', { knowledge: { pitch: 'We build a CRM that keeps follow-ups on time', callToAction: 'a short call', products: [{ name: 'Northwind CRM', description: 'a CRM for small sales teams' }] }, quietStart: '00:00', quietEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6], maxPerLeadPerDay: 10 });
  await must(token, 'PUT', '/ai-rep/settings', { enabled: true, mode: 'AUTOPILOT' });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell` });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${APP}/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(L.PASSWORD);
  await page.locator('button[type=submit]').click();
  await page.waitForURL((u) => !u.pathname.includes('login'), { timeout: 30_000 });

  await page.goto(`${APP}/ai/sales-rep?tab=settings`);
  const tab = page.getByRole('tab', { name: /settings/i });
  if (await tab.count()) await tab.first().click();
  const card = page.getByTestId('ai-rep-lead-to-client');
  await card.waitFor({ timeout: 30_000 });
  const stored = () => prisma.aiRepSettings.findUnique({ where: { tenantId } });
  const before = await stored();
  check('L1', 'everything is off at first', !before.researchEnabled && !before.continueAfterCallEnabled && !before.feedbackEnabled && before.convertMode === 'OFF');
  const saved = async () => { await page.waitForTimeout(900); };
  for (const [name, asks] of [['Research each lead first', false], ['Go on after a call', true], ['Follow up after meetings and ask for feedback', true], ['Call only leads who agreed to AI calls', false]]) {
    await card.getByRole('switch', { name }).click();
    if (asks) await page.getByRole('button', { name: 'Turn on', exact: true }).click();
    await saved();
  }
  await card.getByText('Automatic', { exact: true }).click();
  await page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await saved();
  await card.locator('input.input').fill('Client Paper, 12 King Street, Toronto');
  await card.getByRole('button', { name: 'Save address' }).click();
  await saved();
  const after = await stored();
  check('L2', 'each choice made on the screen is stored', after.researchEnabled && after.continueAfterCallEnabled && after.feedbackEnabled && after.requireCallConsent && after.convertMode === 'AUTO' && after.senderAddress.includes('King Street'), after);
  await card.screenshot({ path: path.join(SHOTS, 'l2c-settings.png') });

  const address = `ada-l-${RUN}@lead.invalid`;
  const made = await must(token, 'POST', '/leads', { firstName: 'Ada', lastName: 'Testperson', email: address, companyName: `Ada Works ${RUN}`, phone: '+14165550199', assignedToId: employee.id });
  const lead = made.lead || made;
  await must(token, 'POST', '/ai-rep/enrollments', { leadIds: [lead.id] });
  const row = () => prisma.aiRepEnrollment.findFirst({ where: { tenantId, leadId: lead.id } });
  await run('process', new Date(), (await row()).id);
  const sent = async () => (await state()).sent.filter((m) => m.to.includes(address));
  check('L3', 'researched, then the first email went out with the business address', Boolean((await row()).research) && (await sent()).length === 1 && /12 King Street/.test((await sent())[0].text), { sent: (await sent()).length });
  await page.goto(`${APP}/leads/${lead.id}`);
  const ai = page.locator('.ai-rep-lead-card');
  await ai.waitFor({ timeout: 30_000 });
  await ai.locator('summary').click();
  await ai.screenshot({ path: path.join(SHOTS, 'l2c-lead.png') });

  const last = (await sent()).at(-1);
  await control('deliver', { from: address, to: mailbox, subject: `Re: ${last.subject}`, inReplyTo: last.messageId, text: 'Yes, let us go ahead.' });
  await must(token, 'POST', '/emails/fetch-now', {});
  await run('process', new Date(Date.now() + 60_000), (await row()).id);
  const won = await prisma.lead.findUnique({ where: { id: lead.id } });
  check('L4', 'the written yes made one client, once', won.converted && won.status === 'WON' && (await prisma.client.count({ where: { tenantId } })) === 1 && (await row()).outcome === 'CONVERTED', { status: won.status, outcome: (await row()).outcome });
  check('L5', 'one thank-you, nothing more', (await sent()).length === 2, (await sent()).map((m) => m.text.slice(0, 80)));
  await page.reload();
  await ai.waitFor({ timeout: 30_000 });
  check('L6', 'the lead page says they became a client', /Became a client/.test(await ai.innerText()));
  await ai.screenshot({ path: path.join(SHOTS, 'l2c-client.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${APP}/ai/sales-rep?tab=settings`);
  if (await tab.count()) await tab.first().click();
  await card.waitFor({ timeout: 30_000 });
  await card.screenshot({ path: path.join(SHOTS, 'l2c-settings-phone.png') });
  check('L7', 'no error on any screen', problems.length === 0, problems);
  await browser.close();
  await prisma.$disconnect();
  process.exit(L.results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
