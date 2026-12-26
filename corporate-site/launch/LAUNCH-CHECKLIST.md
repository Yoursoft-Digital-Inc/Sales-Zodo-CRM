# Before this website goes live

The website describes these features as working. On 26 December 2026 the code did not fully do them. Finish each one, or change the text on the pages named.

"AI" below means `backend/src/modules/ai-rep`. Paths start at `backend/src/modules` unless they say otherwise.

## Details to fill in

These are placeholders, or facts that could not be found. Your answers go in the file named.

| What | Now on the site | Where to change it |
| --- | --- | --- |
| Prices | Placeholders: $149, $249 and $399 a month | `PLANS` in `launch/pages.mjs`, "start at $149" in the same file, and the price check in `test-build.mjs` |
| Phone, address, support hours, legal company name | Left out. The company website could not be read, and the number in the old files is a dummy | `about` in `launch/library.mjs`, Contact in `launch/build-launch.mjs` |
| Refunds | "Yes. Write to us." The Terms page says fees are **non-refundable**, so the two disagree | Terms of Service, then the answer in `launch/pages.mjs` |
| Setup | Moving data in is free. The site says to ask us what more help costs | `launch/pages.mjs`, Pricing questions |
| Stored in Canada | The main server is a Canadian host. The nightly copies and call recordings go to a storage bucket whose country is set only on the server. **Check that it is in Canada.** AI, WhatsApp, text and call companies handle data outside Canada. With the planned ElevenLabs voice, the words the AI speaks on calls are saved in the US. The Security page says these services can be outside Canada | `S3_REGION` / endpoint in the server's `.env` |
| Team on the About page | Left out. The six people on the old page have stock photos. Send real names and photos to bring it back | `about` in `launch/library.mjs` |
| Canadian anti-spam and calling rules | The WhatsApp article and the consent text come from CRTC pages. Ask a lawyer before the AI makes sales calls | `launch/articles.mjs` |
| French | 16 pages are written. **A French speaker should read them before launch.** The blog, tutorials, What's New, the legal pages, login, sign-up and the CRM itself are in English only. If you sell in Quebec, ask a lawyer what the law there needs in French | `launch/fr.json` and `launch/fr-live.json` |
| Pictures in the home hero | "100+ Integrations" shows Gmail, Slack and Google Calendar with a "Planned" label. It is the live hero, so it was left as it is. Nothing in the code connects to Slack or Google Calendar | The live site's hero |
| Legal pages | They tell Google that the main copy is on www.zodo.ca. Keep that only if both sites share the same terms | `corporate-site/build.mjs` |
| Page not found | The site has its own "page not found" page, but the server may still show its own. Open a wrong address after launch and check | The server's nginx settings |
| Footer and menu on tablets | Between about 770 and 1,240 pixels wide the footer heading runs into the links, and the Industries menu doesn't open. The live site does the same. It was left because the menu and footer were not to be changed | `reference/styles.css` |

## Fix first

| # | Promise | Pages | What is missing | Where |
| --- | --- | --- | --- | --- |
| 1 | Automation runs for customers | Home, Automation, Leads, Deals, Proposals, Invoices, Pricing | The `automation` module is in no signup plan, so rules and reminders don't run for new customers | `auth/signup-access.ts` |
| 2 | Demo confirmation draft | Home, Automation, Deals | Every customer's draft says "Zodo Sales" and sales@zodo.ca instead of their own business | `projects/projects.service.ts:1036` |
| 3 | Plans and prices | Pricing | The website sells Starter, Growth and Pro at $149, $249 and $399. Sign-up shows Basic, Standard and Premium at $29, $79 and $149. Choose one | `frontend/src/hooks/useSignupWizard.ts:121` |
| 4 | What each plan includes | Pricing | Basic has no deals. Meeting booking and reports are only in Premium | `auth/signup-access.ts` |
| 5 | 14-day free trial, user limits | Every "Start free" button, Pricing | No trial end date and no limit on users was found | `auth/auth.service.ts:229` |

## WhatsApp, text and calls

| # | Promise | Pages | What is missing | Where |
| --- | --- | --- | --- | --- |
| 6 | The AI answers on WhatsApp, by text and by phone | WhatsApp and calls, AI Sales Rep, Home, Product, What's New, Pricing | Never tested with real messages or calls. Each customer needs a WhatsApp Business or Twilio account and approved templates. Calls also need the calling service address (`AI_VOICE_PLATFORM_URL`) | AI |
| 7 | The AI says it's an AI on calls | AI Sales Rep, WhatsApp and calls | This is set in the outside calling service. Check it there | `docs/ai-sales-rep/PHASE_2_AI_CALLS.md` |
| 8 | Size, date and other answers are saved on the lead | WhatsApp and calls | They stay in the conversation. Only time zone, country and phone are filled in | `ai-rep/ai-rep.lead-details.ts:29` |

## Automation

| # | Promise | Pages | What is missing | Where |
| --- | --- | --- | --- | --- |
| 9 | Quiet leads and deals, expired proposals, contracts about to expire | Automation, Leads, Deals, Proposals | The rules exist but nothing starts them | `automation/sales-automation.service.ts:410` |
| 10 | Demo meeting goes on the calendar | Home, Automation, Deals | It uses the closing date, or the next working day at 10:00 UTC, not the agreed time. It isn't linked to the deal | `projects/projects.service.ts:950` |
| 11 | Unanswered proposal: task, then alert | Home, Automation, Proposals | The task has no owner and no link to the deal | `automation/sales-automation.service.ts:2516` |
| 12 | Accepted proposal: the team is told | Home, Automation, Proposals | The deal moves, but nobody gets a notification | `automation/sales-automation.service.ts:2758` |

## Money

| # | Promise | Pages | What is missing | Where |
| --- | --- | --- | --- | --- |
| 13 | Proposal becomes an invoice without retyping | Proposals, Deals | Customer details are copied, the lines are not | `frontend/src/pages/Quotes.tsx:1135` |
| 14 | Everyone gets the final signed proposal | Proposals | Works for contracts only | `contracts/contracts.service.ts:157` |
| 15 | Bank lines match your records | Invoices | Only transfers between bank lines are matched | `accounting-engine/transfer-intelligence/transfer-matching.service.ts:177` |
| 16 | Forecast of open deals | Deals, Home | Won deals are counted too | `analytics/analytics.repository.ts:858` |

## Smaller ones

| # | Promise | Pages | What is missing | Where |
| --- | --- | --- | --- | --- |
| 17 | No price goes out unless it's in your details | AI Sales Rep | Answers are checked. Follow-up emails only follow the instruction | `ai-rep/ai-rep.writer.ts` |
| 18 | The AI Sales Rep works every lead | AI Sales Rep, Home | It skips Gmail, Yahoo and similar addresses unless the setting is changed | `ai-rep` settings |
| 19 | Booking page in Starter | Pricing | The booking settings are inside the AI Sales Rep, so a plan without the AI can't open them | AI Sales Rep, Settings |
| 20 | Proposal notes stay private | Proposals | The "Notes" field is called internal, but the public signing page's data includes it. Fix this one early | `quotes/quotes.service.ts:307` |
| 21 | Consent is recorded | WhatsApp and calls | Lead forms have no consent box yet | form builder |

This list comes from reading the code, not from running every feature. Test each one in the CRM before you tick it off.
