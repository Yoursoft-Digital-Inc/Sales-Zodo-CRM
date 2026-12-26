# Phase 4 — Smarter

Status: **built and tested on the developer's Mac (26 December 2026), not released** (see Progress at the end). Part of the [AI Sales Rep plan](README.md).
Read [`AGENT_GUIDE.md`](AGENT_GUIDE.md) first. Needs Phase 1, and Phase 2 or 3
(or both) live. Each part below can be built and shipped on its own, in the
order given.

Repositories: Sales CRM for all parts; the platform for part B.

## Goal

Turn interested leads into booked meetings without a person in the middle, let
the AI look things up during a call, and show the owner what works.

---

## Part A — Meeting booking

### What exists (checked 9 December 2026)

- `CalendarEvent` has a timezone, and `/engagement/meetings` can create
  meetings (`backend/src/modules/engagement/`, `backend/src/modules/meetings/`,
  `backend/src/modules/calendar/`).
- A `bookings` module exists (`backend/src/modules/bookings/`) but its routes
  are **commented out** in `backend/src/routes/index.ts` (lines ~49 and ~211),
  and `frontend/src/pages/BookingPages.tsx` uses mock data.
- No sync with Google or Outlook calendars was found.

**First step: read the `bookings` module and decide with the user** whether to
finish it or build a small new availability service. Do not switch the
commented routes back on without reading what they do and testing them.

### Design

- **Availability settings** per user who takes meetings: working days and
  hours, meeting length (default 15 or 30 minutes), buffer between meetings
  (default 15 minutes), earliest notice (default 4 hours), how far ahead
  (default 14 days), timezone.
- **Free slots** = working hours minus existing `CalendarEvent` rows for that
  user, minus buffers.
- **Double-booking protection:** booking a slot checks it is still free inside
  a database transaction; a taken slot returns "that time was just taken" with
  three new options.
- **Public booking link** per user: a signed, unguessable URL that shows free
  slots and books one. It can carry a lead reference so the meeting is linked.
- **How the AI uses it:**
  - Email, WhatsApp, SMS: when a lead is interested or asks to meet, the AI
    offers three slots in the lead's timezone plus the booking link. A reply
    choosing one ("Thursday 2 pm works") is booked by the AI and confirmed.
  - Calls: see Part B.
- **After booking:** a `CalendarEvent` for the owner, a confirmation to the
  lead on the channel they used (by email with a link to the manage page, where the `.ics` file downloads), the enrollment
  moves to `COMPLETED` with outcome `MEETING_BOOKED`, the lead's status becomes
  `QUALIFIED`, a notification to the owner, and a reminder to the lead 24 hours
  and 1 hour before (email, plus message if consented).
- **Reschedule and cancel** links in the confirmation.
- With booking on, "interested" no longer means an immediate handover: the AI
  first tries to book. Two failed attempts to agree a time → handover.

### A1 finding (read on 9 December 2026) and the approach taken

- `backend/src/modules/bookings/` is plain CRUD on the `Booking` model (a client's
  service appointment: title, start, end, status, client, assignee). It has no
  availability, no slot list, no public link, no reminders, and **no conflict
  check at all**: two requests for the same time both succeed. Its routes stay
  commented out and the module is left as it is; nothing in it was switched on.
  `BookingPages.tsx` is not routed and shows made-up event types, views and
  bookings.
- **Approach (the simplest safe one):** a new small module
  `backend/src/modules/ai-rep/booking/` with two new tables, `AiRepAvailability`
  (one row per user who takes meetings, off by default, with an unguessable link
  token) and `AiRepMeeting` (one row per booked meeting). A booked meeting also
  writes a `CalendarEvent` (type MEETING, linked to the lead) so it shows on the
  owner's calendar. `BookingPages.tsx` is rewritten on real data and routed.
- **Double booking:** a Postgres exclusion constraint on `AiRepMeeting` (same
  tenant, same owner, overlapping time, status BOOKED) is the guarantee; an
  advisory lock per owner and an overlap check against buffers and calendar
  events run first, so the loser gets "that time was just taken" and new options
  instead of a database error.
- **Choices where the design left room:** one set of working hours for all
  working days (not per-day hours); the grid of slots is every `meetingMinutes`
  from the start of the day, a slot is free when nothing (a meeting or a
  calendar event) touches it or its buffer; the slot list only knows the CRM
  calendar. **Open question for the owner:** if the owner also keeps meetings in
  Google or Outlook, those are invisible here, so the working hours must be set to
  hours that are really free (calendar sync would be its own task, see Risks).
- The booking switch is `AiRepSettings.bookingEnabled` (default off). Without it,
  and without an enabled availability for the lead's owner, "interested" is
  handed over exactly as before.

### Tasks

- **A1** Read the bookings module; write a short finding and agree the approach.
- **A2** Availability settings and the free-slot service, with tests for
  timezones, daylight-saving changes, buffers and notice.
- **A3** Booking with double-booking protection; public link; reschedule and
  cancel; `.ics` generation.
- **A4** Engine: slot offers, understanding a chosen time (a model call that
  returns one of the offered slots or "none"), confirmations, reminders.
- **A5** Screens: availability settings, the public booking page (phone-first),
  meetings on the lead and dashboard; replace the mock data in
  `BookingPages.tsx`.
- **A6** End-to-end, including two people booking the same slot at once.

---

## Part B — The AI looks things up during a call

### What exists

The platform's tools are built-in only (`book_appointment`, `create_lead`,
`send_email`, `send_sms`, `end_call`, and a knowledge tool) in
`apps/api/src/modules/tool/`. The `Tool` model has a name and a schema but no
URL: **there are no custom tools that call another system.**

### Design

- **Platform:** a new tool type "CRM tool". During a CRM call the AI may call
  these, and the platform forwards each as a signed HTTPS request to the CRM
  (same signature scheme as the Phase 2 webhooks), with the call id and the
  external lead id.
- **Tools:**

  | Tool | Returns |
  |---|---|
  | `get_product_info(name)` | The product's details and price from the business knowledge |
  | `check_availability(day?)` | Up to three free slots in the lead's timezone |
  | `book_meeting(slot)` | Confirmation, or "taken" with new options |
  | `request_callback(time)` | Confirms the callback is scheduled |
  | `mark_do_not_call()` | Confirms; the platform then ends the call politely |

- **Speed:** each tool has a 2-second budget. The AI says a short filler line
  ("Let me check that for you") while waiting. A timeout or error returns a
  safe answer ("I'll have someone confirm that by email") and the CRM is told
  to follow up.
- **Safety:** tools only act on the lead of the current call; the CRM checks
  the call id is open and belongs to that lead. Tools return facts only, never
  instructions.

### Tasks

- **B1** Platform: CRM tool type, signed forwarding, timeout and fallback,
  tests. Realtime session registers the tools only for CRM calls.
- **B2** CRM: the tool endpoints, signature check, per-call authorisation,
  tests.
- **B3** Prompt update: when to use each tool; tests with scripted calls.
- **B4** Real test calls to the owner's phone: ask a price, book a meeting,
  ask for a callback.

### B2 as built (CRM side)

- Routes (public, signed): `POST /api/v1/public/ai-rep/voice-events/:tenantId/tools/{get_product_info|check_availability|book_meeting|request_callback|mark_do_not_call}`.
  The platform appends `/tools/<name>` to the registered webhook address, which is the existing voice-events address.
- Same signature check, secret and tenant lookup as the result webhook; each `requestId` is handled once (stored in
  `AiRepWebhookEvent` as `tool:<requestId>`). A call is served only when it is open (status DIALING, not handled, not
  ended), in this tenant, and belongs to `externalLeadId`; everything else is `200 {success:false}` with one fixed message.
- No model call. The meeting times offered during a call are kept on `AiRepCall.offeredSlots` and `book_meeting` books only
  one of them, through the Part A booking service (source `CALL`, confirmation through the existing notices).
- `request_callback` sets the enrollment's next step to a call at that time (inside calling hours) and makes a task for the owner;
  `mark_do_not_call` blocks the number (source `ai-rep-call-tool`, the platform is not told again) and the call guard skips later call steps.
- `call.follow_up_needed`: one task for the owner per call and tool, one `CALL_FOLLOW_UP` event.
- Timeline: `CALL_TOOL` for every tool answered, `DO_NOT_CALL`, `MEETING_BOOKED`, `CALL_FOLLOW_UP`.
- Migration `20261218000000_add_ai_rep_call_tools` (`AiRepCall.offeredSlots`, index on tenant and platform call id).

---

## Part C — Reports

### Design

A **Results** tab on the AI Sales Rep page, for a chosen date range:

- **Funnel:** enrolled → contacted → replied or answered → interested →
  meeting booked → won. Counts and percentages.
- **By channel:** emails sent, open rate, reply rate; calls placed, answer
  rate, average length, outcomes; messages sent, delivery rate, reply rate.
- **By product pitched:** reply rate, interested rate, meetings.
- **By step:** which step in the plan gets the replies.
- **By time:** answer rate by hour of day and weekday (lead's local time).
- **Opt-outs:** rate per channel, with a warning above a threshold (default
  2% for email, 3% for messages).
- **Cost estimate:** AI tokens, call minutes and message counts multiplied by
  prices the owner enters. Labelled as an estimate.
- **Time saved:** actions the AI took (a count, not a money claim).
- Export to CSV.

Numbers come from `AiRepEvent`, `AiRepCall`, `AiRepMessage`, `Email` (opens)
and the lead's final status. Use database aggregates (`groupBy`, `count`), not
loading rows into memory. Where a number cannot be measured, show "not
measured", never a guess.

### Tasks

- **C1** Aggregation service with tests on seeded data (known inputs, known
  outputs, including empty ranges and timezone boundaries).
- **C2** API with date range and tenant isolation tests.
- **C3** The Results tab with charts from the existing chart components
  (`frontend/src/components/planora/tpl/Charts.tsx`), loading and empty states,
  CSV export.

### Part C as built

- Routes (owner or admin only, tenant from the session): `GET /ai-rep/reports/results?from=YYYY-MM-DD&to=YYYY-MM-DD` or `?days=N`
  (whole days in the tenant zone, at most 366, default last 30; unknown parameters and bad dates are 400),
  `GET` and `PUT /ai-rep/reports/settings` (currency, prices per email, call minute, SMS, WhatsApp, opt-out warning levels).
- Migration `20261219000000_add_ai_rep_reports`: `AiRepSettings.reportSettings` (JSON) and an index on `AiRepMeeting(tenantId, enrollmentId)`.
- The funnel counts leads enrolled in the range; a stage counts a lead that reached it or a later stage; Won is the lead status today.
  Everything else is counted by the day it happened, in the tenant zone. Hours and weekdays are in the lead's own zone.
- Everything is aggregated in the database (7 raw queries, no id lists). AI model tokens are always "Not measured": the counters live in Redis per day.
- The CSV is built in the browser; any cell starting with `= + - @`, a tab or a carriage return gets a leading apostrophe.

---

## Part D — Tuning

Each item is small and independent. Build only those the reports show are
worth it.

- **D1 Best time to call.** After a lead misses a call, pick the next attempt's
  hour from the tenant's own answer-rate-by-hour data, once there are at least
  50 answered calls. Before that, keep the morning/afternoon alternation.
- **D2 Intro variants.** Two versions of the step-1 instruction; leads are
  split evenly; the report shows reply rates. No automatic winner until each
  version has at least 100 sends; the owner picks.
- **D3 Reply matching by thread.** Match a reply to a lead by the email's
  `In-Reply-To` / `References` headers against sent message ids, so a reply
  from a different address (a colleague, a personal account) is still linked.
  Check first what the IMAP poller stores.
- **D4 Knowledge gaps.** List the questions the AI handed over because the
  knowledge had no answer, so the owner can add FAQs.
- **D5 Re-engagement.** Leads that ended as `NO_RESPONSE` can be re-enrolled
  after a set time (default 60 days) with a different opening. Never for
  opted-out leads.
- **D6 Durable job queue.** Only if volume needs it (more than about 5,000
  active enrollments or the worker tick taking over 30 seconds): move the
  worker to BullMQ, which is already a dependency. Measure first.

### D1 as built (best time to call)

- Switch: `AiRepSettings.bestCallTimeEnabled` (default **off**), in Settings, Phone calls ("Best time to call"). Migration
  `20261221000000_add_ai_rep_best_call_time` (one column, so the next deploy is a schema release and needs a backup reference).
- Only after a **missed** call (no answer, busy, voicemail) that is under the attempt limit. A failed call keeps the existing rule.
- Data: this tenant's calls of the last 180 days, by hour of day in the lead's own zone (the tenant's when the lead has none:
  the same rule as the Results tab "By hour"). One grouped query, kept 10 minutes per tenant (`ai-rep.best-time.ts`).
- Minimum samples: at least **50 answered calls**, and an hour counts only with at least **10 placed calls** and only when it
  overlaps the calling hours. Below that, and whenever the switch is off, the morning/afternoon alternation stays exactly as before.
- Best hour = highest answer rate (ties: more calls, then the earlier hour). If the lead was just missed at that hour, the second
  best is used when there is one. The retry is the next calling day at the start of that hour (not before the calling hours start).
- Every missed-call retry event (`RESCHEDULED`) carries `metadata.timing` = `BEST_HOUR` or `ALTERNATE` (plus the hour and its
  rate); a failed count falls back to the alternation and never blocks the result.
- Visible effect: the Results tab has a "Best time to call" card (Off / Not enough data yet / In use, answered calls of 50 needed,
  the top three hours, and how many retries in the period went to the best hour or alternated), also in the CSV. The API adds
  `bestTime` to `GET /ai-rep/reports/results`.
- Tests: `tests/unit/ai-rep-best-time.spec.ts`, `tests/integration/ai-rep-p4-best-time.db.test.ts`,
  `frontend/src/features/ai-rep/reports/best-time.test.tsx`, `frontend/src/features/ai-rep/components/ai-rep-best-time-setting.test.tsx`.

### D2 as built (intro variants)

- Switch: `AiRepSettings.introTest` (JSON, **null = off**), in Settings, "First email test": a switch and two short texts,
  version A and version B (how the first email opens, at most 500 characters each, both needed and different to switch on).
  Owner or admin only: `GET` and `PUT /ai-rep/intro-test`, `POST /ai-rep/intro-test/winner` (`{ variant: "A" | "B" | null }`).
  Migration `20261222000000_add_ai_rep_intro_test` (the settings column, `AiRepEnrollment.introVariant` and `introTestId`, one
  index), so the next deploy is a schema release and needs a backup reference.
- "The step-1 instruction": the first email's writer instruction stays as before and gets one added line with the owner's text
  in an `<intro_approach>` block, marked as guidance for the angle and style only (it cannot change the rules or add facts).
  Later emails are unchanged. With the test off (or when the test cannot be read) the first email is written exactly as before.
- Split evenly, per tenant: a lead whose first email is written gets the version with fewer leads assigned in the current test
  (a tie at random); a retry keeps its version, whether the writing or the
  sending failed or the send had to wait (the version is stored before the email is written). The version is stored on the enrollment with the draft, so
  in approve-first mode the send after approval carries it too. `DRAFT_READY` and the first `EMAIL_SENT` event carry
  `metadata.introVariant` and `introTestId`. A re-enrolment clears the version.
- Changing either text starts a new test (new test id, counts from zero, a pick cleared); switching off and on keeps the test.
- Numbers (one grouped query, this tenant only, the current test since it started, not the chosen range): sends = first emails
  sent with that version; replied = leads with an email reply after it in the same run (an automatic away message does not
  count, nor a reply after a re-enrolment); interested = replies classed interested or meeting request.
- Minimum samples: no leader is named and nothing can be picked until **each version has at least 100 sends** (checked again on
  the server when picking). Nothing is applied automatically: the owner picks on the Results tab (with a confirmation); every
  new lead then gets the picked version and is no longer counted in the test. The pick can be undone (the split resumes).
- Visible effect: the Results tab has a "First email test" card (Off / Not enough data yet / Ready to pick / Version X picked,
  both texts, sends of 100 needed, leads replied, reply rate, interested, the leading version, the pick buttons), also in the CSV.
  The API adds `introTest` to `GET /ai-rep/reports/results`.
- Tests: `tests/unit/ai-rep-intro-test.spec.ts`, `tests/integration/ai-rep-p4-intro-test.db.test.ts` (through the real engine),
  the intro-test routes in `tests/integration/ai-rep-p4-reports-api.db.test.ts`,
  `frontend/src/features/ai-rep/reports/intro-test.test.tsx`.

### D3 as built (reply matching by thread)

- What the IMAP poller stored before: `Email.messageId` and, in `Email.threadId`, the `In-Reply-To` header. `References` was dropped.
  It is now kept in `Email.referenceIds` (at most 50 ids: the first and the 49 newest). Mail stored before this release has no
  `References`, so it can be matched by `In-Reply-To` only.
- Switch: `AiRepSettings.threadMatchEnabled` (default **off**), in Settings, Limits and leads ("Match replies by thread"). Off means
  only the lead's own address is looked at, exactly as before. Migration `20261223000000_add_ai_rep_thread_match` (two columns), so
  the next deploy is a schema release and needs a backup reference.
- Match: a received email, newer than the last handled reply, whose `In-Reply-To` or `References` names the message id of an email
  the AI sent to this lead (the newest 40, an earlier run included), in the same tenant. That covers first emails, follow-ups,
  answers, call-time notes, offered meeting times, and meeting confirmations, new times, reminders and cancellations.
- Each check reads at most 20 of the lead's own replies and 20 from others, counted apart: other people's messages never push
  the lead's own out. A WhatsApp or SMS message does not move the "read up to here" mark of the emails.
- Never matched: bounces (empty sender, mailer-daemon, postmaster), this tenant's own users and connected mailboxes, and another lead
  the AI is working (that reply belongs to that lead's own enrollment).
- A reply from another address is logged with that address and linked to the lead in the mailbox (`Email.leadId`, only when empty). The
  AI **never answers it by itself**, keeps no draft, books nothing, plans no call and learns no phone or time zone from it: a person
  takes over. "Not interested" stops the plan; a request to stop also puts both addresses on the do-not-email list; a colleague's
  away message changes nothing in the plan and keeps an answer that waits for its sending time.
- The email writer is told that such a message came from someone else, not from the lead or the rep.
- The lead's own words win: when both wrote, everything up to the lead's newest own reply is handled first and decides, and only
  the lead's words are read by the AI (the owner is told that someone else also wrote). A later reply from another address is
  handled at the next check.
- When that first step ends the run (not interested, stop, meeting booked), or a text message ends it, the emails still unread are
  read at once: linked, logged, the owner told, and a request to stop goes to the do-not-email list. Nothing is sent and the run
  keeps its status and outcome. An email that arrives after a run has ended is not read by the AI, as before.
- No minimum sample: this is a match, not a statistic, and the report shows counts.
- Visible effect: the Results tab has a "Replies matched by thread" card (On / Off, email replies in the period, those linked by
  thread, leads linked by thread), also in the CSV. The API adds `threadMatch` to `GET /ai-rep/reports/results`.
- Known limit: a mail provider that replaces the Message-ID while sending (Amazon SES does) cannot be matched this way.
- Tests: `tests/unit/ai-rep-thread-match.spec.ts`, `tests/integration/ai-rep-p4-thread-match.db.test.ts` (through the real mail
  parser and engine), `frontend/src/features/ai-rep/reports/thread-match.test.tsx`,
  `frontend/src/features/ai-rep/components/ai-rep-thread-match-setting.test.tsx`.

### Requests to stop as built

Code `ai-rep.stop-gate.ts` and `ai-rep.quotes.ts`, tests `ai-rep-p4-stops.db.test.ts`, table `AiRepMailCheck` (migrations
`20261226120000_add_ai_rep_mail_check` and `20261226130000_add_ai_rep_mail_check_keys`; search indexes in
`20261226140000_add_ai_rep_reply_search_indexes`). It has no switch of its own.

**When.** Right before the AI contacts a lead: a planned email, call or message, an answer, a meeting offer, a meeting reminder,
an approval. Whatever ended an earlier run (a person, a booking, no response), a lead added again is checked at its first
contact. Confirmations, moves and cancellations are not checked. Messages a person sends are not checked.

**What is read.**
- Received mail from the lead's address and from every address the AI wrote to them at, the trash included, and mail from others
  in the AI's email threads while thread matching is on. A colleague who is also a lead the AI is working counts in the thread
  even with matching off; who answers them does not change. Bounces, our own mail and our own people are left out before any
  limit.
- Nothing older than 90 days before the AI first worked on the lead. Newest first, at most 10 a lead and 30 a business in one
  worker minute; the lead waits until all of it has been read.
- Our own quoted email and unsubscribe footer are taken out first. A quoted line that could be a request to stop is taken out
  only together with a neighbouring line of ours.
- Up to 20,000 characters of an email. Of a longer one only the start and the end are read, and it is never "clear".

**Verdicts.** Stop, clear, unreadable or too long, kept for each email. A stop or clear email is not read again; a reply already
classified before this release is taken as read, unless it is longer than 3,000 characters.
- A stop puts the address (and the other sender) on the do-not-email list; the run stops as `OPTED_OUT`. If a person takes the
  address off the list, that same email does not block again.
- A failed read holds the contact and is tried again after 5, 15, 60, then every 180 minutes. A reply that arrives while the
  model is down is kept unread and handled later. A message the provider refuses (400, 413, 422) goes to a person, as does an
  unusable answer. Three different emails of a business refused with a 400 in a row are treated as a wrong setting, so as an
  outage (counted in each server process).

**What the owner sees.** A note on the lead's timeline (or activity), at most once a day. A notification naming a held lead, at
most one a day for an owner and one for a lead about the same emails. A notification when a reply has waited over an hour in an
outage, once for a lead.

**Several unread emails.** One rule wherever they are read: those tried least often come first and one failing email never
keeps the others from being read, as a failed one waits for its time. When the model cannot be reached, no other undecided one is
tried in that pass. An undecided
unreadable email holds the lead; a decided one does not, but every decided one is tried before the lead is contacted. When the
newest reply cannot be read and a person decided about it, the replies that came with it are still handled.

**A person's decision.** Only for an email a notification naming that lead told the owner about: resuming the run or adding the
lead again records who decided, for that email only. It is still read once more right before every contact; the decision
counts when that read fails, and a stop read in it always counts.

**Also.**
- Inside one batch of replies, each earlier email is read on its own, so a stop behind a newer message is seen at once. A call
  result that ends a run reads the unread emails after the webhook has been answered.
- With the AI Sales Rep off for a business nothing is read; a stop found earlier still holds its reminders.
- Limits: only mail synced into the CRM is seen. An email that can never be read holds its lead until a person who was told
  about it decides, so with many held leads some wait days to be named. An away message older than a newer text never brings
  the next contact forward. A lead with more than ten decided unreadable emails waits until they can be read. The engine's search for new replies does not use the sender index (about 40 ms at 300,000 emails).

An unsubscribe through the link is noted on the lead (`OPT_OUT`, `ai-rep.unsubscribed.ts`), so Results counts it after a run
has ended too, once for a lead. Limits of that count: a lead who wrote first by SMS or WhatsApp and was never written to by the
AI on that channel can show as opted out with nobody contacted; a request to stop found only in an email after a run ended is not
counted.

### D4 as built (questions the AI could not answer)

- Switch `knowledgeGapsEnabled`, off by default. Off: the prompts and model schemas are the same as before and nothing is stored.
- On: the email classifier, the SMS / WhatsApp classifier and the thinking step also return `unanswered_question`
  (`ai-rep.gap-prompt.ts`). When the thinking step ran, its value counts.
- A gap is kept only when that field has a question **and** the reply is handed to a person because an answer is missing. A draft
  waiting for approval, the answer limit, sending hours, a mailbox or send failure, a model failure and a wrong person are never
  gaps. The code also drops questions about discounts, contracts, complaints, legal matters or asking for a person, and anything
  touching a never-say topic.
- Stored text is plain: tags, links, email addresses and the lead's own name and company are removed (whichever apostrophe or
  dash is used), at most 300 characters. Anything of seven digits or more that could be a phone number is removed; only a date,
  or a count followed by its unit ("1000000 records") or written after a currency sign, stays. It is never put into a prompt.
  Other people's names are left to the model to keep out.
- Grouping uses no model call. Two questions join only when they are the same words in the same order, ignoring capitals,
  extra spaces, a greeting at the start, accents on Latin letters and punctuation at the end. One exception: "what does X cost",
  "how much is X", "how much does X cost" and "what is the price of X" are one question for the same X. So the same question
  worded differently usually makes a second row.
- A lead's name that is also an everyday word (Price, Will, May) is removed only where it is clearly a name (first and last
  name together, after Mr, Ms or Dr, after "I am", "my name is" or "this is").
- Table `AiRepKnowledgeGap`; each time asked is a
  `HANDOVER` event with `metadata.gapId`, and every count comes from those events of the business.
- Answering adds the FAQ and closes the question in one transaction with the settings row locked; the same FAQ question again
  replaces the answer; at 40 FAQs it is refused. `PUT /ai-rep/settings` takes an optional `knowledgeFaqsSeen` (the FAQ questions
  the form was opened with): FAQs added after that are kept instead of being overwritten.
- Report `gaps`: "not measured" (`measured: false`, nulls) while the switch is off and no question was ever kept; otherwise
  numbers, zeros included. A business that switched it on, got no question and switched it off again reads as not measured.
- Calls are not covered.
- Known limits (QA round 14, all low, accepted): two questions that differ only in a removed link or long number are kept as one
  ("ISO 9001-2015" and "ISO 27001-2022"); a phone number directly before a unit word, with unusual separators or in non-Latin
  digits stays in the text; a very short surname that is also an everyday word (Do, An, To, So) is removed from the question.

### D5 as built (writing again to quiet leads)

Code `ai-rep.reengage.ts`, tests `ai-rep-p4-reengage.db.test.ts`.

- Switch `AiRepSettings.reengageEnabled` (default **off**) and the waiting time `reengageAfterDays`. Off: the last email keeps its
  wording and nothing is marked or started.
- A run that ends as `NO_RESPONSE` is marked as allowed to come back only when the switch is on at that moment, at least one email
  went out, and every email of the run is recorded as not promising to stop. Runs that ended before, or with the old "I will not
  write again" wording, never come back. Once per lead, ever.
- With the switch on, the last email of a first run asks the model to say it is the last one for now and not to promise never to
  write again.
- The rules are about the person: every lead record of the business with the same email address or phone number.
- Never again: do not contact, do-not-email list, any opt-out of a number, a "no" (also one a person logged), a meeting they
  booked, anything received from or about them since the AI last wrote (a reply, a colleague's answer, a bounce, a message, a
  call), already written to again. A reply to any email the AI sent, meeting emails included, counts.
- Not now (looked at again later): another open run, no email, no active owner, a status a person moved on, a personal address
  when those are not allowed, an upcoming meeting or call.
- The waiting time counts from the later of the end of the run and the last email, message, call or held meeting with them. A lead
  not started within 90 days of falling due is dropped.
- The sweep runs in the worker: at most 20 starts a day per business, oldest first, businesses taking turns, under a lock. Nothing
  starts while the AI is off or paused, the knowledge is not ready, or the plan does not start with an email.
- The same rules are asked again before every planned contact, right before an email is sent, and on approval; the owner is told
  when they block. Once the lead has
  answered in the new run, only opt-outs and a "no" still block. A run stopped for an opt-out gets the outcome `OPTED_OUT`,
  otherwise none. A check that cannot be read starts and sends nothing.
- The first email of the new run takes a new angle and a subject no earlier email used (rewritten once, else a person gets it).
  It is left out of the intro test.
- Results tab: leads started again, first emails sent, replied, interested, meetings, and how many are waiting.
- Limits: the new wording of the last email and of the new opening is an instruction to the model, not a check on its text; only
  mail synced into the CRM is seen; upcoming meetings are known only from CRM records (bookings and calendar events). Replies are
  not classified here: anything that arrived rules the lead out.

### D6 measurement (13 December 2026)

Script: `backend/scripts/ai-rep-load-tick.ts` (refuses anything but a throwaway database, removes what it seeded). Seeded 5
tenants with the AI on and 5,000 ACTIVE enrollments, all due at once (the worst case for the reads), on the local throwaway
database `zodo_airep_build`, then timed the worker with `AI_REP_WORKER=off` (no timer, direct calls):

| Measured | Result |
|---|---|
| Seeding 5,000 enrollments | 0.9 s |
| Candidate read "due work" (median of 5) | 1.1 ms |
| Candidate read "reply checks" (median of 5) | 0.9 ms |
| One full `runTick()` (10 enrollments processed) | 0.094 s |
| Second `runTick()` (next 10) | 0.050 s |
| `runMessageWakeups()` / `runMaintenance()` | 0.000 s / 0.014 s |

- The seeded owners have no mailbox, so each processed lead stops at the mailbox check (the engine's reads and the guard, no AI
  model call, nothing sent). A real email step adds one model call and one SMTP send per lead; that cost depends on the batch size
  (at most 10 enrollments per tick, `BATCH_SIZE`), not on how many enrollments are active, so a queue would not make it smaller.
- **Decision: no BullMQ.** A tick is far below 30 seconds at 5,000 active enrollments and the reads stay indexed and constant; the
  worker is unchanged. Re-measure with the script if a tenant's real ticks (the log) approach 30 seconds.

**Repeated by QA on 26 December** (throwaway database, local):

- Round 6 (merged Phase 4 branch, before the stop check): one tick took 0.06 s.
- Round 13 (commit `b01aa06a`, with D4, D5 and the stop check): the load check passed. No timing was written down for it.
- The stop check and the engine changed a little after round 13 and the load was not measured again. The decision stands.

---

## Done when

- **A:** an interested lead can book a meeting by reply or link, with no
  double bookings, and gets a confirmation and reminders.
- **B:** on a call the AI answers a price question from the knowledge and
  books a meeting, within the time budget, and falls back safely on failure.
- **C:** the Results tab matches hand-counted numbers on test data.
- **D:** each item built has a test and a visible effect in the reports.

## Rollout notes

- **btree_gist (double-booking rule in the database).** The booking migration no longer fails when the database role cannot install the `btree_gist` extension. It then skips the `ai_rep_meeting_no_overlap` constraint, marks the table comment "overlap rule MISSING", and the worker logs one warning at startup. Bookings are still protected by the per-owner lock. To get the database-level rule: install btree_gist as a superuser (`CREATE EXTENSION btree_gist;` in the database), then run `npm run booking:add-overlap-rule` in `backend` (safe to run again; exits with code 2 and the steps if the extension is still missing).

## Booking fixes round 1

Notice caps (per address 4 a day, per link 150 bookings a day, per address 12 bookings a day, in `AiRepNoticeCap`, address stored only as a hash), guest notices do not use the tenant AI allowance, only an ACTIVE enrollment offers or books, e-mail address normalised for the 3-open limit (inside the lock), a deleted lead's `ref` books unlinked, upcoming = booked and future only and past newest first (server side), invalid `startsAt` gives 400, recurring events older than 400 days still block, reminder wording follows the real gap (no 24 hour reminder for a meeting booked under 20 hours ahead), DST-gap working hours never give an early slot. Screens: old-link warning, regenerate keeps edits, Move/Cancel only for future booked meetings, auto-booking toggle disabled until booking hours are on (`workspaceHoursOn` from the availability API), arrow keys on the day picker.

## Risks

| Risk | Mitigation |
|---|---|
| The owner's real calendar lives elsewhere (Google, Outlook) and the CRM does not know about those meetings | Ask the owner in Part A1. If so, calendar sync becomes a prerequisite and its own task. |
| A slow tool makes the call awkward | 2-second budget, filler line, safe fallback |
| Reports are read as exact when data is thin | Show sample sizes; "not enough data yet" below a minimum |
| Tuning on too little data | Minimum sample sizes; the owner chooses winners |

## Progress

- Part A: - [x] A1 - [x] A2 - [x] A3 - [x] A4 - [x] A5 - [x] A6
- Part B: - [x] B1 - [x] B2 - [x] B3 - [ ] B4
  - B1 and B3 were built and merged in the ai-agent-platform repository (commit 8201058 and its fixes).
  - B4 (real test calls to the owner's phone) waits for a live platform server and a tenant Twilio number.
- Part C: - [x] C1 - [x] C2 - [x] C3
- Part D: - [x] D1 - [x] D2 - [x] D3 - [x] D4 - [x] D5 - [x] D6 (measured, no change needed)
  - The check for a request to stop (above) was added with D. Not yet done with a real model: the owner's
    [reply check](OWNER_CHECKLIST.md#release-of-phase-4) before the AI sends by itself.
