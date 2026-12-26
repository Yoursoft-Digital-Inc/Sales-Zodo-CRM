# Owner's checklist — what only you can arrange or decide

Part of the [AI Sales Rep plan](README.md). The build can start on Phase 1
without any of this, but each later phase waits on the items listed for it.
Tick items as they are done.

## Do now (these take time)

- [ ] **Change the secrets that were exposed on the server on 6 December.**
  The other app's deploy command showed them in the server's process list:
  the `zodo` server password (also the sudo password), the Twilio auth token,
  and the demo-leads signing key. This matters more now, because the same
  Twilio account will place calls and send messages.
- [ ] **Start WhatsApp Business approval** in Twilio (Meta approves the
  business and each message template; it takes days). Needed for Phase 3.
- [ ] **Ask a lawyer about your calling and messaging rules** (see "Legal").
  Needed before Phases 2 and 3 contact real leads.
- [ ] **Decide the server plan** (see "Servers"). Needed for Phase 2.

## Decisions

| Decision | Options | Recommendation |
|---|---|---|
| **Autonomy mode** | "Approve first message" or "Autopilot" | Start with "approve first message"; move to autopilot after a week of reading what it sends |
| **Who the AI emails as** | The lead's assigned owner's mailbox | Keep; make sure each owner's mailbox is connected |
| **Personal email addresses** (gmail and similar) | Skip (today's rule for cold sequences) or allow | Allow only for leads who contacted you first |
| **New leads assigned automatically?** | All new leads, by rule (e.g. by source), or by hand | By hand at first, then by rule |
| **Countries to call and message** | Canada, India, others | Start with one country |
| **Does the AI say it is an AI on calls?** | Yes / no | **Yes.** It is honest, and several places require it |
| **Voicemail** | Hang up, or leave a short message | Hang up at first |
| **Messaging without recorded consent** | Not allowed (default) or allowed | Not allowed |
| **Phase order** | Calls then messaging, or messaging then calls | Whichever channel your leads answer more |

## Phase 1 — email autopilot

- [ ] Fill in the **business knowledge**: a 2–3 sentence pitch; each product
  with what it is, who it is for and its price or price range; current offers;
  the 10–20 questions leads ask most, with your answers; common objections and
  your answers; what you want leads to do next (for example "a 15-minute
  call"); topics the AI must never discuss (discounts, contracts, legal).
- [ ] Make sure every lead owner's **mailbox is connected** in the CRM and can
  send and receive.
- [ ] Give each lead a **timezone** where it differs from yours.
- [ ] Have a **database backup** taken before the deploy (this release changes
  the database).
- [ ] Add a few **test leads with your own email addresses** and act as the
  lead: reply interested, ask a question, say no, unsubscribe.

## Phase 2 — AI calls

- [ ] **One successful live test call** on the agent platform as it is today.
  Listen for voice quality and delay. If it is not good enough, calls wait.
- [ ] A **server for the agent platform** with a public HTTPS address.
- [ ] A **Twilio phone number** that can call your target country, with your
  business name registered where the country requires it (caller ID
  registration reduces "spam likely" labels).
- [ ] An **OpenAI account with Realtime API access** and a spending limit.
- [ ] Storage for recordings (S3-compatible). Decide **how long recordings are
  kept** (for example 90 days).
- [ ] Choose the AI's **voice, language and opening line**.
- [ ] **Listen to every recording** in the first week.

## Phase 3 — WhatsApp and SMS

- [ ] WhatsApp sender **approved**, and the three templates (intro, missed
  call, follow-up) **approved by Meta**.
- [ ] A Twilio number or messaging service for **SMS** in your target country.
  India: DLT registration and approved templates. United States: 10DLC
  registration.
- [ ] Decide how you record **consent** (web form tick box, said on a call,
  written request).
- [ ] Test on your own phone: template, a reply, STOP, START.

## Phase 4 — smarter

- [ ] Your **working hours and meeting length** for bookings.
- [ ] Tell us **where your real calendar lives**. If it is Google or Outlook
  and not the CRM, syncing it becomes part of the work.
- [ ] The **prices you pay** (per call minute, per message, per AI usage) for
  the cost estimate.

## Release of Phase 4

This release changes the database (9 changes, called "migrations"). In testing they took under 2 seconds with 300,000 emails.
Nothing goes live until you say so. Do the steps in this order.

### Decide first: who pauses your customers' businesses, and who tells them

"Pause everything" is set separately in each business. Some businesses on the system are your customers', not yours.

- [ ] **Decide who presses the pause for them** (their own administrator, or a developer with your permission; a developer would
  have to do it on the server, there is no button for another business) and **who tells them**, before the release.
- [ ] **Tell them what they will notice** (the list further down).

### The steps

- [ ] **1. A tested backup.** Ask for a backup of the live database and uploaded files made just before the release, and for proof
  that it can be restored: the developer restores it into a separate, empty database and shows you that your leads and emails are
  there. A backup nobody has restored is not enough.
- [ ] **2. Pause each business** that has the AI switched on: press "Pause everything" (AI Sales Rep, Settings). Some changes
  have no switch and work as soon as the release is live.
- [ ] **3. Check the time in British Columbia on the live server.** Ask the developer what time the server would use for Vancouver
  on a December date. It must be 7 hours behind world time (UTC-7). An out-of-date server says 8 hours behind (the Mac used for
  building does). Until it is right, do not let the AI call, text or book meetings with British Columbia leads: in winter it could
  be an hour later for them than the AI thinks.
- [ ] **4. Your yes.** Nothing below happens without it.
- [ ] **5. Release.** The developer puts the change on the `main` branch and starts the "Deploy to VPS" workflow by hand, giving
  the backup's reference. Putting it on `main` alone releases nothing. The workflow runs the tests, applies the database changes,
  switches to the new version and checks that the server answers. ([How it works](../../deploy/README-sales-deploy.md).)
- [ ] **6. Check the site.** Sign in, open Leads, your mail and the AI Sales Rep pages.
- [ ] **7. Check that each new switch is off** in each business:

  | Switch (AI Sales Rep) | What it does |
  |---|---|
  | Test two first emails | Tries two openings of the first email and compares replies |
  | Recognise replies from other addresses | Links a reply sent from a colleague's or personal address to the lead |
  | Write again to quiet leads | Writes once more to a lead who never answered |
  | Collect unanswered questions | Keeps the questions the AI could not answer, so you can answer them once |
  | Best time to call (in the call settings) | Retries a missed call at the hour your leads most often answer |

  Switches you already had (the AI itself, calls, text messages, WhatsApp, meeting booking) stay as you set them.
- [ ] **8. The real reply check, before the AI sends by itself.** Make a separate test business with a test lead whose mailbox you
  control. Send it the 13 replies in the [real reply check](REAL_REPLY_CHECK.md) (also from Outlook and from a phone for replies
  1 and 3) and note what happened to each. Testing so far used a stand-in for the AI model, so this is the first check of how the
  real one reads people.
  - A missed request to stop (replies 1, 2, 9, 10 or 13) means **do not switch automatic sending on**.
  - A lead stopped by mistake (replies 3 or 11) loses a lead but sends nothing unwanted. Report it.
  - "Approve first" does not hold everything: you approve the first email to each lead and the email answers the AI writes,
    but planned follow-ups, meeting messages, calls, and texts and WhatsApp messages (answers too) go by themselves. So do this check before you un-pause real leads, in either
    mode.
- [ ] **9. Test calls, text messages and WhatsApp with your own accounts and your own phone.** Connect your own accounts in
  Settings and add a test lead with your own number.
  - Calls: let the AI call you. Listen for the voice, the delay, whether it gives only facts you wrote down, and whether "do not
    call me again" stops further calls. This needs the calling platform to be running on a server.
  - Text message and WhatsApp: let the AI write to you, answer it, then reply STOP and check that nothing more arrives.
- [ ] **10. Un-pause, with low daily limits**, and read what it sends for the first week.

### What a business will notice, even with every new switch off

- Before contacting a lead, the AI now reads that lead's earlier replies for a request to stop, up to 90 days back. Some leads
  will be stopped or held that would have been written to before, meeting reminders included, with a little extra AI cost.
- If the AI cannot read an email, it sends nothing to that lead and tells you. Read the email yourself (look in the trash too).
  If they ask to stop, mark the lead "do not contact". If not, pause and resume the lead, and the AI carries on.
- While the AI model is unavailable, replies wait instead of going to a person.
- Emails still unread when the AI finishes with a lead are now read, and you are told.
- The AI Sales Rep and Booking pages have no Create button, and Cmd/Ctrl+N does nothing there. Elsewhere that shortcut no longer
  presses switches, checkboxes or tabs.
- A question appears before turning on "Assign new leads automatically" or "Allow personal email addresses" (both now save at
  once), and before leaving a page with unsaved changes.
- Results and Knowledge show new cards, as off or not measured. Results now count each lead's current round only, so **old
  numbers can change**. Unsubscribes by link are now counted and shown on the lead.
- Smaller things: new wording under Mode, "Try again" on the public booking pages, a better phone layout, links such as "v2.0"
  are no longer removed from messages, and "Help me write" no longer shows someone else's email as your own.

### If something is wrong: how to go back

This was tried on 26 December on a copy on the developer's Mac with made-up leads, not on the live server.

1. **Press "Pause everything" in every business.** It stops the AI in the new version and in the old one.
2. **Ask the developer to put the previous version back and leave the database as it is.** In the test the old version started on
   the new database, its AI Sales Rep pages answered, and its background work ran. Do not restore the backup for this.
3. **Keep the AI paused until a fixed new version is live. Un-pausing on the old version is not safe.** In the test the old
   version, not paused, emailed people the new version had stopped short of writing to:
   - a lead who asked to stop and was then added to the AI again, before the AI had looked at that request;
   - a lead the new version was holding because it could not read their email;
   - a lead whose colleague had asked to stop, from another address, before the AI had handled it.

   It did not email people who had unsubscribed with the link, whose request to stop had already been acted on, or who were
   marked "do not contact". Nobody can make a complete list of the unsafe leads (a colleague's address is not linked to the
   lead by the old version), so there is no safe shortcut.

   While paused, emails still arrive and you can read and answer them yourself. The AI does not act on them until it is un-paused.

**The last resort is restoring the backup**, only if the database itself is damaged. Everything since the backup is then gone:
new and changed leads, the record of emails sent and received, meetings, calls, messages, and **unsubscribes and requests to
stop**. The AI could write again to people who had said no, so keep it paused until those requests have been entered again from
the mailbox. The developer restores into an empty database and keeps the current one; never over the live database.

**For the developer:**

- The normal deployment refuses the previous release as it was: its database check sees the 9 new changes and stops before
  switching, so the new version keeps running.
- What passed that check: a release with the product code from before Phase 4, but with `backend/prisma` and
  `backend/tests/unit/ai-rep-{schema,calls-schema,messaging-schema,channels-schema}.spec.ts` kept from Phase 4. It built, and
  its database check passed. The workflow's full test run was not tried on this mix.
- Faster, but not scripted and not tried: switch the live backend and frontend back to the previous build the deployment keeps
  on the server (see [the deployment notes](../../deploy/README-sales-deploy.md)).

## Legal (not legal advice: confirm with a lawyer)

The rules depend on the country of the person you contact.

| Topic | Canada | India |
|---|---|---|
| Email | CASL: consent (express or implied, for example an existing business relationship or a published business address used for a relevant message), sender identity, and a working unsubscribe that is honoured within 10 business days | No single anti-spam law like CASL; follow good practice and honour opt-outs |
| Calls | The National Do Not Call List and telemarketing rules apply to unsolicited calls; calls using automated voices have stricter rules; calling hours are limited | TRAI rules: the DND registry, and commercial calls must come from registered numbers |
| SMS / WhatsApp | CASL applies to commercial electronic messages | TRAI DLT registration and approved templates for commercial SMS; WhatsApp needs opt-in under Meta's policy |
| Recording calls | Tell the person the call is recorded | Tell the person the call is recorded |

Questions to take to the lawyer:

1. Do my leads count as having consented, for each channel? (Leads who filled
   in my form are different from leads I found myself.)
2. Can an AI voice call business numbers I found publicly, in each country?
3. What must the AI say at the start of a call?
4. How long may I keep recordings and transcripts?

Whatever the answers, the system always: identifies the business, honours
opt-outs on every channel, stays inside calling hours, and keeps a record of
every contact.

## Running costs (you will pay these directly)

| Item | Charged by | Driven by |
|---|---|---|
| AI writing and reply handling | OpenAI | Number of emails and replies (small) |
| AI voice | OpenAI Realtime | Minutes on calls (the largest AI cost) |
| Phone calls | Twilio | Minutes, destination country |
| Phone number | Twilio | Monthly |
| SMS | Twilio | Per message segment, destination country |
| WhatsApp | Twilio + Meta | Per conversation or template, by country |
| Recording storage | Storage provider | Hours of audio kept |
| Server for the agent platform | Hosting provider | Monthly |

Prices change, so no figures are given here. Before each phase goes live, set a
daily maximum in the settings and a spending limit in each provider's account.

## Servers

- The server was upgraded on 24 December 2026 to 6 GB of memory, 4 CPUs and
  58 GB of disk. It runs several products. Before the upgrade (3.8 GB) it ran
  out of memory during a deploy on 6 December, and earlier that day the disk
  was full. Check free memory and disk before every release.
- The AI agent platform is **stopped** there for now (files and code are kept).
- For Phase 1 the current server is enough: the engine's background work is
  light.
- For Phase 2 the agent platform needs to run reliably during calls. Options:
  a separate server for it, or a larger shared server (8 GB or more). Live
  voice should not share a machine that sometimes runs out of memory.
- Building the apps on GitHub instead of on the server would stop deploys from
  using the server's memory. This is a separate improvement worth doing.

## Go-live checks (each phase)

- [ ] All automated tests pass; the end-to-end check in the phase document was
  done and its result written down.
- [ ] Database backup taken (when the phase changes the database).
- [ ] Deployed with the new feature **off**.
- [ ] Switched on for your own test leads first.
- [ ] Daily limits set low.
- [ ] You know where the **pause everything** switch is.
- [ ] After a week: limits raised only if the emails, calls and messages you
  reviewed were good and the opt-out rate is low.
