# Before this website goes live

The website describes these features as working. On 26 December 2026 the code did not fully do them. Finish each one, or change the text on the pages named.

"AI" below means `backend/src/modules/ai-rep`. Paths start at `backend/src/modules` unless they say otherwise.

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
| 6 | The AI answers on WhatsApp, by text and by phone | WhatsApp and calls, AI Sales Rep, Home, Pricing | Never tested with real messages or calls. Each customer needs a WhatsApp Business or Twilio account and approved templates. Calls also need the calling service address (`AI_VOICE_PLATFORM_URL`) | AI |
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
| 18 | Custom pipelines | Pricing | Deal stages are a fixed list | `projects/projects.service.ts:45` |

This list comes from reading the code, not from running every feature. Test each one in the CRM before you tick it off.
