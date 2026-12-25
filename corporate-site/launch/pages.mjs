// Content of every page on the Sales launch site.
// Features that the CRM can't do yet are listed in LAUNCH-CHECKLIST.md. Clear that list before going live.
import { readFileSync } from "node:fs";
import { flows, router, mover, replies, talks, booking, signing, chasing, history, importer, icon } from "./demos.mjs";
import { screen } from "./screen.mjs";

// Real width and height on every picture, so pages don't jump while loading.
const size = (name) => {
  const b = readFileSync(new URL(`./img/${name}.webp`, import.meta.url)), kind = b.toString("latin1", 12, 16);
  if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1];
};
const img = (name, alt, eager) => { const [w, h] = size(name); return `<img src="/zodo-site/assets/launch/${name}.webp" alt="${alt}" width="${w}" height="${h}"${eager === "high" ? ' fetchpriority="high"' : eager ? "" : ' loading="lazy"'}>`; };

const TRY = '<a class="btn" href="/signup">Start free for 14 days</a>';
const DEMO = '<a class="btn line" href="/book-demo">Book a demo</a>';
const mark = (text) => text.replace(/\*([^*]+)\*/g, "<em>$1</em>"); // *words* take the page's colour
const hero = (label, h1, p, name, alt, phoneName, phoneAlt) => `<section class="hero"><div class="wrap"><div class="say"><span class="label">${label}</span><h1>${mark(h1)}</h1><p class="lead">${p}</p><div class="btns">${TRY}${DEMO}</div></div><div class="stage">${screen(name, alt, { eager: true })}${phoneName ? `<div class="phone solo play">${img(phoneName, phoneAlt, true)}</div>` : ""}</div></div></section>`;
const show = (h, body, name, alt, flip) => `<section class="show band${flip ? " flip" : ""}"><div class="wrap"><div class="txt"><h2>${h}</h2>${body}</div>${screen(name, alt, { className: "lift" })}</div></section>`;
const wide = (h, body, name, alt) => show(h, body, name, alt).replace('"show band', '"show wide band');
const index = (h, rows, id) => `<section class="band"${id ? ` id="${id}"` : ""}><div class="wrap index"><h2>${h}</h2><dl>${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join("")}</dl></div></section>`;
const swap = (h, before, after, us = "What ZODO does", them = "What you do by hand today") => `<section class="band grey"><div class="wrap"><header class="head"><h2>${h}</h2></header><table class="table"><thead><tr><th scope="col">${them}</th><th scope="col">${us}</th></tr></thead><tbody>${before.map((b, i) => `<tr><td>${b}</td><td class="us"><span>${icon("check", "tick")}${after[i]}</span></td></tr>`).join("")}</tbody></table></div></section>`;
const fact = (text, who, href, meaning) => `<section class="fact"><div class="wrap"><div class="box"><p class="big">${text}</p><div><p>${meaning}</p><p class="small"><a href="${href}" rel="noopener">${who}</a></p></div></div></div></section>`;
const faq = (rows) => `<section class="band"><div class="wrap index"><h2>Questions people ask</h2><div class="faqs">${rows.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</div></div></section>`;
const close = (h, p) => `<section class="close"><div class="wrap"><div class="box"><div><h2>${h}</h2><p class="lead">${p}</p></div><div class="btns">${TRY}${DEMO}</div></div></div></section>`;

/* ---------- home ---------- */
const STEPS = [
  ["Lead", "Maya fills in your form.", "Leads arrive from your web forms, a CSV file, another tool or by hand. Each one gets an owner, a score and a follow-up task.", "leads", "Lead list in ZODO: Maya Chen of Birchwood Dental has just arrived at the top"],
  ["First reply", "The AI writes. You approve.", "The AI Sales Rep drafts a reply from the facts and prices you gave it. If it doesn’t know an answer, it asks you.", "ai-approve", "Email to Maya drafted by the AI, with an Approve and send button"],
  ["Deal", "Her project joins the pipeline.", "Each deal shows its value, its next step and how many days are left. Move it along and the forecast updates.", "pipeline", "Sales pipeline in ZODO: the reception refit moves to Demo completed"],
  ["Proposal", "She opens it and signs online.", "Send a link. See when it’s viewed, and get it signed without printing anything.", "proposals", "Proposal list in ZODO: a sent proposal changes to accepted"],
  ["Paid", "The invoice follows itself up.", "Reminders go out before and after the due date, and stop when the payment is recorded.", "invoices", "Invoice list in ZODO: an overdue invoice changes to paid"],
];
const STEP_COLOURS = ["a-teal", "a-violet", "a-blue", "a-orange", "a-green"];
const story = `<section class="dots story"><div class="wrap"><header class="head"><span class="pill">How it works</span><h2>Follow one lead from hello to paid</h2><p class="lead">Maya manages a dental office and wants a new reception area. Here is what happens to her request.</p></header>
<div class="steps" role="group" aria-label="Steps">${STEPS.map((s, i) => `<button type="button"${i ? "" : ' aria-current="step"'}>${s[0]}</button>`).join("")}</div>
<div class="track" tabindex="0" role="region" aria-label="Follow one lead">${STEPS.map((s, i) => `<article class="slide ${STEP_COLOURS[i]}"><div><h3>${s[1]}</h3><p>${s[2]}</p>${i < STEPS.length - 1 ? `<button class="next" type="button">Next: ${STEPS[i + 1][0].toLowerCase()}</button>` : ""}</div>${screen(s[3], s[4])}</article>`).join("")}</div></div></section>`;

const FEATURES = [
  ["automation", "Automation", "Ready-made rules create the tasks, reminders and alerts your team forgets."],
  ["ai-sales-rep", "AI Sales Rep", "Writes to your leads, reads their answers and hands you the ones who want to talk."],
  ["whatsapp-sms-calls", "WhatsApp, text and calls", "Answers customers on the channel they use, and books the meeting."],
  ["leads", "Leads", "Collects every enquiry, flags duplicates and gives each one an owner."],
  ["deals", "Deals and forecast", "Shows what each deal needs next and what you’re likely to close."],
  ["meeting-booking", "Meeting booking", "Your own booking page, with confirmations and reminders."],
  ["proposals", "Proposals and contracts", "Send a link, see when it’s opened and get it signed online."],
  ["invoices", "Invoices and bookkeeping", "Bill, remind, record the payment and keep the books in step."],
];
const featureRows = FEATURES.map(([slug, name, text]) => [`<a href="/features/${slug}">${name}</a>`, text]);
const EVERYDAY = [
  ["Email", "Connect your mailbox and read, write and schedule email next to the customer it’s about."],
  ["Tasks and calendar", "One list and one calendar for calls, meetings and follow-ups."],
  ["Sequences", "Plan a run of call and task reminders once, then reuse it for every lead."],
  ["Ask Zodo AI", "Ask about your pipeline in plain words, or have it update a record. Nothing changes until you approve it."],
  ["Reports", "Leads, deals, revenue and team activity, ready to export."],
  ["Team and permissions", "Give each person a role and choose what they can see and do."],
  ["Files, chat and time", "Share files, message your team and track hours in the same place."],
  ["<a href=\"/security\">Security</a>", "Roles, an activity log and nightly copies of your data."],
];

// Each feature with the screen that shows it, and that screen's colour.
const PEEKS = {
  automation: ["rules", "Automation rules in ZODO, each with its steps"], "ai-sales-rep": ["ai-overview", "AI Sales Rep overview in ZODO"],
  "whatsapp-sms-calls": ["inbox", "Lead list in ZODO, where conversations are kept"], leads: ["leads", "Lead list in ZODO with a new lead at the top"],
  deals: ["pipeline", "Sales pipeline in ZODO with a deal changing stage"], "meeting-booking": ["calendar", "ZODO calendar with a new visit on it"],
  proposals: ["proposals", "Proposal list in ZODO with a proposal being accepted"], invoices: ["invoices", "Invoice list in ZODO with an invoice being paid"],
};
export const COLOURS = { automation: "a-indigo", "ai-sales-rep": "a-violet", "whatsapp-sms-calls": "a-sky", leads: "a-teal", deals: "a-blue", "meeting-booking": "a-rose", proposals: "a-orange", invoices: "a-green" };
const others = (here) => `<nav class="wrap others" aria-label="More features"><p>More features</p>${FEATURES.filter(([slug]) => slug !== here).map(([slug, name]) => `<a href="/features/${slug}">${name}</a>`).join("")}</nav>`;
const prop = (name, w, h) => `<img class="prop p-${name}" src="/zodo-site/assets/launch/prop-${name}.webp" alt="" width="${w}" height="${h}">`;

const home = `<section class="dots first">${prop("note", 538, 550)}${prop("tick", 242, 242)}${prop("reminder", 480, 586)}${prop("clock", 240, 240)}
<div class="mid"><div class="marks"><span><img src="/zodo-site/assets/zodofavicon512by512gg.svg" alt="ZODO" width="76" height="76"></span><span><img src="/zodo-site/assets/proudly-canadian-90px.svg" alt="Proudly a Canadian company" width="76" height="76"></span></div>
<h1>The sales CRM <span>that does the follow-up</span></h1><p class="lead">Leads get an owner, deals get a next step and invoices get chased, even on your busiest day. Made for small and mid-sized businesses.</p><div class="btns">${TRY}${DEMO}</div></div>
<div class="show-off">${screen("pipeline-violet", "The ZODO sales pipeline: a pointer moves the reception refit from Qualification to Demo Completed and the forecast changes", { eager: true })}<div class="phone solo play a-grape">${img("phone-deals", "The sales pipeline on a phone", true)}</div></div></section>
${flows("What slips when you’re busy?", "Choose the one you know best and watch what ZODO does about it.", ["lead", "deal", "quote", "bill"], '<a class="more" href="/features/automation">See all the automations</a>', "Automation")}
${story}
<div class="a-violet">${show("An AI rep that *asks before it guesses*".replace(/\*([^*]+)\*/, "<em>$1</em>"), `<p class="lead">Write down what you sell and what it costs. The AI Sales Rep follows up your leads by email, WhatsApp, text and phone, using only what you told it.</p><ul><li>Reads every reply and decides what comes next</li><li>Books meetings in free times on your ZODO calendar</li><li>Hands the lead to you when a person is needed</li></ul><p><a class="more" href="/features/ai-sales-rep">Meet the AI Sales Rep</a></p>`, "ai-overview", "AI Sales Rep overview with leads being worked, replies and the latest activity", true)}</div>
${swap("Still using a spreadsheet?", ["Someone has to remember to call back", "Two people can answer the same lead", "You find out about a late invoice when you look", "The sheet knows what you typed, not what was said", "A proposal is a file in somebody’s email"],
  ["Every new lead gets a follow-up task with a due date", "Each lead has one owner", "Reminders go out before and after the due date", "Emails, notes, calls and tasks sit on the lead", "You see when it’s opened and when it’s signed"], "ZODO", "A spreadsheet")}
${index("Everything in ZODO Sales", featureRows, "solutions")}
${close("See it with your own leads in it.", "Try it free for 14 days, or let us show you around.")}`;

/* ---------- features ---------- */
const features = `<section class="hero short"><div class="wrap"><div class="say"><span class="label">Our product</span><h1>Sales CRM features, <em>from first enquiry to paid invoice</em></h1><p class="lead">Eight jobs ZODO takes off your list. Each page shows how one of them works.</p></div></div></section>
<section class="band jobs-band" data-jobs><div class="wrap jobs"><ul>${FEATURES.map(([slug, name, text], i) => `<li class="${COLOURS[slug]}${i ? "" : " on"}"><a href="/features/${slug}"><h2>${name}</h2><p>${text}</p>${icon("arrow-right")}</a></li>`).join("")}</ul>
<div class="peek">${FEATURES.map(([slug], i) => `<div class="${COLOURS[slug]}" data-peek${i ? " hidden" : ""}>${screen(...PEEKS[slug])}</div>`).join("")}</div></div></section>
<div class="a-orange">${show("And your day in one place", `<p class="lead">Tasks, calls and meetings from every lead and deal land on the same list, so you start the morning knowing who to call. Finish one and move it to Done.</p>`, "tasks", "Task board in ZODO: a task moves from In progress to Done")}</div>
<section class="band grey a-grape"><div class="wrap"><header class="head"><h2>The same work <em>on your phone</em></h2><p class="lead">ZODO runs in your phone’s browser. There’s nothing to install.</p></header><div class="fan play">${[["phone-leads", "The lead list on a phone"], ["phone-deals", "The sales pipeline on a phone"], ["phone-tasks", "The task list on a phone"]].map(([name, alt], i) => `<div class="phone" style="--i:${i}">${img(name, alt)}</div>`).join("")}</div></div></section>
${index("Also included", EVERYDAY)}
${index("Connects with", [
  ["Your mailbox", "Connect it with IMAP and SMTP. Emails leave from your own address and replies come back to it."],
  ["Your website", "Put a ZODO form on a page, or share it as a link."],
  ["Other tools", "Send new leads in through a webhook, from Zapier or your own software."],
  ["WhatsApp Business", "Connect your business number to answer customers from ZODO."]], "integrations")}
${fact("92% of small businesses surveyed use some digital tools. Only 10% say they are fully digital.", "Canadian Federation of Independent Business, 2025, survey of 1,372 businesses", "https://www.cfib-fcei.ca/hubfs/research/reports/2025/SMEs%20Digital%20transformation%20journey%202025-EN.pdf", "Most teams already have a form, a spreadsheet, an inbox and an invoicing tool. The work is in carrying things between them. ZODO keeps them together, so there’s less to carry.")}
<div class="band"></div>${close("Start with the job that hurts most.", "You can add the rest when you’re ready.")}`;

/* ---------- automation ---------- */
const automation = `${hero("Automation", "Sales automation for *the steps people forget*", "Something happens in your sales. ZODO does the next step. There’s nothing to program: the rules are ready, and you can switch any of them off.", "rules", "Automation page in ZODO: the steps of a contract rule light up one after another")}
${flows("Choose a problem. Watch it get handled.", "Five moments where work usually goes missing.", ["lead", "deal", "quote", "bill", "won"])}
${swap("The typing you can stop doing", ["Copy a form enquiry into a spreadsheet", "Ask the team who is taking this one", "Write “call Maya back” on a sticky note", "Set up the meeting, then the prep, then the follow-up", "Check which proposals nobody has answered", "Email customers about unpaid invoices", "Enter each payment again in the books"],
  ["The lead is saved with its source and details", "It goes to the person with the fewest open leads", "A follow-up task is made, with a due date", "All three appear when the deal moves to “Demo scheduled”", "The owner gets a task on day one and an alert on day two", "Reminders go out before and after the due date", "A recorded payment goes to bookkeeping by itself"])}
${index("38 rules, ready to use", [
  ["<a href=\"/features/leads\">Leads</a>", "New lead, contacted, qualified, converted, disqualified, and leads that have gone quiet."],
  ["<a href=\"/features/deals\">Deals</a>", "New deal, stage change, won, lost, and deals that haven’t moved."],
  ["Proposals", "Created, sent, accepted, declined and expired."],
  ["Contracts", "Created, sent, signed, declined, about to expire and expired."],
  ["Invoices and payments", "Sent, partly paid, paid, cancelled, corrected and refunded."],
  ["Expenses", "Created, approved, changed or deleted, with the books kept in step."],
  ["You stay in charge", "Switch any rule off, change its order, or look back at each time it ran."]])}
${faq([["Do I have to build the automations myself?", "No. They come ready-made and switched on. You turn off the ones you don’t want."], ["Can I see what ran?", "Yes. Every run is in a log, with what triggered it and what it did. If a step fails, you can see that too."], ["Will customers get emails I didn’t check?", "Some. Proposal and contract emails, invoice reminders and payment thank-you notes go out by themselves, and you can switch those rules off. Demo confirmations are drafts that you send. The AI Sales Rep can wait for your approval."], ["Can I turn one rule off and keep the rest?", "Yes. Each rule has its own switch."]])}
${others("automation")}
${close("Let the small jobs do themselves.", "See how one week feels with the reminders running.")}`;

/* ---------- AI Sales Rep ---------- */
const three = `<section class="band"><div class="wrap"><header class="head"><h2>Who does what</h2></header><div class="three">
<div><h3>${icon("robot")}It does alone</h3><ul><li>Sends the follow-ups on the schedule you set</li><li>Reads every reply and sorts it</li><li>Offers free times from your booking calendar</li><li>Stops writing when someone answers</li></ul></div>
<div><h3>${icon("user-check")}It waits for you</h3><ul><li>The first email to a lead, with approval on</li><li>The answers it writes by email, with approval on</li><li>Any question your notes don’t answer</li><li>Leads who want to talk to a person</li></ul></div>
<div><h3>${icon("prohibit")}It never does</h3><ul><li>Quotes a price that isn’t in your notes</li><li>Writes to someone on your do-not-contact list</li><li>Sends more than your daily limit</li><li>Contacts people outside your working hours</li></ul></div></div></div></section>`;
const ai = `${hero("AI Sales Rep", "The AI sales rep follows up. *You close.*", "The AI Sales Rep writes to your leads, reads what they answer and brings you the ones who are ready to talk.", "ai-overview", "AI Sales Rep overview: three leads being worked, one waiting for approval, four replies")}
${replies}
${show("You decide how much it does alone", `<p class="lead">Start with approval switched on. You approve the first email and the answers it writes by email. Follow-ups go out on the schedule you set.</p><ul><li>Working hours and a daily limit that you set</li><li>Take over any lead, or pause everything, at any time</li><li>A list of people it must never contact</li><li>If a price isn’t in your notes, it won’t quote one</li></ul>`, "ai-approve", "Email drafted by the AI in ZODO: a pointer presses Approve and send", true)}
${three}
<section class="band grey way-band"><div class="wrap"><header class="head"><h2>Ready in four steps</h2></header><ol class="way play" style="--n:4">
<li style="--i:0"><h3>Connect your mailbox</h3><p>Emails come from your address, and replies land in your inbox.</p></li><li style="--i:1"><h3>Tell it about your business</h3><p>What you sell, what it costs and the questions people ask.</p></li><li style="--i:2"><h3>Set the limits</h3><p>Hours, daily limit, and what needs your approval.</p></li><li style="--i:3"><h3>Choose the leads</h3><p>Pick them yourself, or let new leads join by themselves.</p></li></ol></div></section>
${index("What it does with your leads", [
  ["Follows up politely", "Four emails unless you choose otherwise: on day 0, 3, 7 and 12. It stops when they answer."],
  ["Answers questions", "Only from the business details you wrote. Otherwise it asks you."],
  ["Books the meeting", "Offers free times from your <a href=\"/features/meeting-booking\">booking calendar</a> and confirms the one they choose."],
  ["Remembers “not now”", "If someone says Friday, it writes on Friday. If they’re away, it waits."],
  ["Hands over properly", "You get the lead, the conversation and a task, so you don’t start cold."],
  ["Shows its results", "See how many leads it worked, who answered and who booked."]])}
${faq([["Will people know it’s an AI?", "Emails come from your mailbox and carry your business name. On calls it says that it’s an AI assistant."], ["Can it make up a price?", "No price goes out unless it’s in your business details. If a customer asks for one that isn’t there, you get the question."], ["What if someone unsubscribes?", "It stops and adds them to your do-not-contact list. Every email includes a way to unsubscribe."], ["Which plan has it?", "The AI Sales Rep comes with the Pro plan. <a href=\"/pricing\">See the plans</a>."]])}
${others("ai-sales-rep")}
${close("Give it five leads and see what comes back.", "Keep approval on and you read the first email before it goes.")}`;

/* ---------- WhatsApp, text, calls ---------- */
const messages = `${talks}
${index("What customers can do from their phone", [
  ["Ask a question", "They get an answer from your own business details, even after closing time."],
  ["Choose a time", "ZODO offers free times from your <a href=\"/features/meeting-booking\">booking calendar</a> and books the one they want."],
  ["Move an appointment", "They open the link in the reminder, choose a new time, and the calendar changes."],
  ["Get a reminder", "A day before and an hour before, on the channel they agreed to."],
  ["Reach a person", "When they ask for one, or the AI isn’t sure, you’re told right away."]])}
${history}
${show("The next person sees all of it", `<p class="lead">WhatsApp, text, email and call transcripts sit together on the lead, so anyone on your team can pick up where the last message ended.</p><ul><li>Calls come with a summary and a transcript</li><li>Agreed times go straight to the calendar</li><li>What the customer told you is saved on the lead</li></ul>`, "inbox", "Lead list in ZODO: a new lead arrives at the top with its status and owner", true)}
<section class="show band grey"><div class="wrap even"><div class="txt"><h2>Only people who said yes</h2><p class="lead">Canada’s anti-spam law asks for consent before you send business messages. You ask for it, and ZODO keeps the record for each person.</p><p><a class="more" href="https://crtc.gc.ca/eng/com500/faq500.htm" rel="noopener">Read the CRTC’s answers about the law</a></p></div>
<ul class="ticks"><li>${icon("check", "tick")}Consent for WhatsApp and text is saved for each person</li><li>${icon("check", "tick")}STOP ends the messages for good</li><li>${icon("check", "tick")}Messages go out in your working hours</li><li>${icon("check", "tick")}There’s a limit on how many a person gets in a day</li></ul></div></section>
${faq([["Do I need my own WhatsApp number?", "You connect a WhatsApp Business number to ZODO. We help you set it up."], ["Who pays for the messages and calls?", "WhatsApp, text and phone providers charge for use. You connect your own provider account, so you see those costs directly."], ["Can I answer a customer myself?", "Yes. Open the lead, take over, and the AI steps back."], ["Will it call people at night?", "No. It keeps to the working hours you set."]])}
${others("whatsapp-sms-calls")}
${close("Answer on WhatsApp while you’re on the road.", "We can show you the setup in a short demo.")}`;

/* ---------- leads ---------- */
const leads = `${hero("Leads", "Lead management where *every lead has an owner*", "Website forms, spreadsheets and phone calls all end up in the same place. Nobody has to ask who is taking this one.", "leads", "Lead list in ZODO: Maya Chen has just arrived at the top")}
${router}
${importer}
${swap("What happens to a lead by itself", ["Look up whether this person wrote before", "Decide who should take it", "Guess who is worth calling first", "Remember to call back", "Type the contact and company in again"],
  ["Duplicates are found when the lead comes in", "The person with the fewest open leads gets it", "A score out of 100 puts the best ones on top", "A follow-up task is due within a day", "The contact and company are made from the lead"])}
${index("Bring them in from anywhere", [
  ["Your own form", "Build a form without code. Share the link or put it on your website."],
  ["A list you already have", "Import a CSV, Excel, JSON or PDF file and check it before anything is saved."],
  ["Other tools", "Send leads in through a webhook, from Zapier or your own software."],
  ["A phone call", "Type it in while you talk. It gets the same follow-up as the rest."],
  ["Lead sources", "See which source each lead came from, so you know what’s working."],
  ["Going quiet", "Leads nobody has touched for a while are brought back to their owner by an <a href=\"/features/automation\">automation rule</a>."]])}
${faq([["How does the lead score work?", "ZODO adds points for facts such as budget, source and how complete the details are. A lead with 75 or more gets a priority task."], ["Can I choose the owner myself?", "Yes. You can change the owner of any lead."], ["Can I import my old list?", "Yes, as a CSV, Excel, JSON or PDF file, with up to 1,000 leads or 10 MB in each. You match the columns and review the rows before you save them. The import brings in leads. Deals, invoices and past emails don’t come across with it."]])}
${others("leads")}
${close("Bring your list. We’ll keep it moving.", "Import your list and start today.")}`;

/* ---------- deals ---------- */
const deals = `${hero("Deals and forecast", "A sales pipeline that shows *what each deal needs next*", "See your whole pipeline on one board. When a deal moves, ZODO prepares the meeting, the task or the follow-up that comes after.", "pipeline", "Sales pipeline in ZODO: a deal moves from Qualification to Demo Completed", "phone-deals", "The pipeline on a phone")}
${mover}
${show("A forecast you didn’t have to build", `<p class="lead">ZODO weighs each open deal by its stage and groups them by closing month. You see what’s likely to come in, and which deals need a push this week.</p><ul><li>By month and by stage</li><li>Deals closing in the next seven days</li><li>Export it for your next meeting</li></ul>`, "forecast", "Sales forecast by month and by stage", true)}
${index("On every deal", [
  ["Value, date and next step", "The three things you check first are on the card."],
  ["The full story", "Emails, notes, calls, tasks and stage changes, in order."],
  ["Deals that stall", "If a deal hasn’t moved, its owner hears about it."],
  ["Won", "The customer record, the closed lead and the check-in date are set for you."],
  ["Lost", "Keep the reason, and get a reminder to try again later."],
  ["Proposal and invoice", "The <a href=\"/features/proposals\">proposal</a> and <a href=\"/features/invoices\">invoice</a> are made from the deal, so nothing is typed twice."]])}
${faq([["Can I use it on my phone?", "Yes. ZODO runs in the browser on your phone, tablet and computer. There’s nothing to install."], ["Are the tasks assigned to someone?", "They go to the person who owns the deal, with a due date."], ["Does the forecast count every deal in full?", "No. A deal in negotiation counts for more than one that has just started."]])}
${others("deals")}
${close("Put your open deals on one board.", "It takes one import, or an afternoon by hand.").replace("It takes one import, or an afternoon by hand.", "Add your open deals by hand, and import your leads from a file.")}`;

/* ---------- booking ---------- */
const meetings = `${booking}
${show("You set the hours. ZODO guards them.", `<p class="lead">Choose your days, your hours, how long a meeting lasts and the break in between. Your booking page only shows times that are really free on your ZODO calendar.</p>`, "hours", "Booking settings in ZODO: a link, working days, hours, meeting length and break")}
<section class="band"><div class="wrap phones"><div class="txt"><h2>One link for your website, email and WhatsApp</h2><p class="lead">Customers open it on their phone, choose a time and they’re done. The <a href="/features/ai-sales-rep">AI Sales Rep</a> uses the same free times when it books for you.</p><ul><li>Times are shown in the customer’s time zone</li><li>They can move or cancel the visit themselves</li><li>The meeting goes straight into your ZODO calendar</li></ul></div><div class="phone solo play">${img("phone-booking", "ZODO booking page on a phone, with free times on Monday")}</div>${screen("calendar", "ZODO calendar for December: a showroom visit appears on Monday the 28th", { className: "lift" })}</div></section>
${swap("No more “does Tuesday work?”", ["Email back and forth to find a time", "Check the calendar for a clash", "Send a calendar invitation", "Remind them the day before", "Start again when they need to move it"],
  ["They choose a free time themselves", "A taken time can’t be booked twice", "A calendar file comes with the confirmation", "Reminders go out a day before and an hour before", "They pick a new time from the same email"])}
${faq([["Can two people book the same time?", "No. As soon as one person books it, the time disappears for everyone else."], ["Does the customer need an account?", "No. They need the link, a name and an email address."], ["Can they add it to their own calendar?", "Yes. The confirmation page has a calendar file that works with common calendar apps."]])}
${others("meeting-booking")}
${close("Send a link instead of five emails.", "Set your hours and share it today.")}`;

/* ---------- proposals ---------- */
const proposals = `${signing}
${wide("Every proposal, and where it stands", `<p class="lead">Draft, sent, viewed, accepted or declined. You can see at a glance who is thinking about it and who hasn’t opened it yet.</p>`, "proposals", "Proposal list in ZODO: a sent proposal changes to accepted")}
${flows("And if she doesn’t answer?", "ZODO keeps an eye on it, so you don’t have to remember.", ["quote", "won"])}
${index("From price to signature", [
  ["Your own services", "Build a proposal from the services and prices you already saved."],
  ["Tax", "Set your tax rate and ZODO adds it to the total."],
  ["Contracts too", "Send a contract the same way. The customer gets a reminder after one day, and you get an alert after three."],
  ["Signed copies", "Everyone gets the final PDF, and yours stays with the deal."],
  ["Straight to the invoice", "Turn an accepted proposal into an <a href=\"/features/invoices\">invoice</a> without typing it again."]])}
${faq([["Can customers sign on a phone?", "Yes. They open the link, read the proposal and sign in the browser."], ["How do I know it was opened?", "Its status changes to “Viewed”."], ["What happens when it expires?", "The owner of the deal is told, so you can renew it or let it go."]])}
${others("proposals")}
${close("Send your next proposal from ZODO.", "And see when it’s opened.")}`;

/* ---------- invoices ---------- */
const invoices = `${hero("Invoices and bookkeeping", "Invoices that *remind your customers for you*", "Send the invoice and let ZODO do the reminding. When the money arrives, your books are up to date too.", "invoices", "Invoice list in ZODO: a payment is recorded and the overdue invoice becomes paid")}
${chasing}
${fact("Canadian small businesses were paid 10.5 days late on average in the September 2026 quarter.", "Xero Small Business Insights, October 2026, about 12,000 businesses", "https://www.xero.com/us/media-releases/canada-xsbi-october-2026/", "A polite reminder at the right moment is the easy part. Remembering to send it to every customer, every time, is the hard part. That’s the part ZODO does.")}
${swap("Fewer evenings with the books", ["Write the same invoice every month", "Check the bank for who has paid", "Send another “just a reminder” email", "Copy payments into the bookkeeping", "Sort bank lines into categories"],
  ["Repeating invoices are prepared as drafts for you to check", "Record a payment once and the balance changes", "Five reminders, sent on time", "Recorded payments are added to the books", "ZODO suggests a category for each imported line"])}
${index("Money, kept in one place", [
  ["Part payments", "Each invoice shows what’s paid and what’s still open."],
  ["Taxes", "See the sales tax you collected, the tax you paid and the difference. GST, HST, PST and QST are set by province on each invoice."],
  ["Expenses", "Log costs and send them for approval."],
  ["Bank import", "Bring in a CSV file from your bank and match it to your records."],
  ["Subscriptions", "Get told 30 days before one renews."]])}
${faq([["How do customers pay?", "They pay you the way they do now. ZODO doesn’t charge cards. You record the payment in ZODO, and the reminders stop."], ["Can I switch the reminders off?", "Yes. Switch them off on a single invoice, or turn the <a href=\"/features/automation\">reminder rule</a> off for everyone. They stop by themselves once an invoice is paid or cancelled."], ["Can my accountant use it?", "You can add your accountant as a user with their own role, or export the records."]])}
${others("invoices")}
${close("Send the next invoice from ZODO.", "Then stop thinking about it.")}`;

/* ---------- pricing: same prices as the site before this one ---------- */
const PLANS = [
  ["Starter", "For small sales teams", "$149", "$1,609", "Up to 2 users", ["Lead management", "Deal pipeline", "Proposals and contracts", "Calendar and booking", "Basic reports", "Email support"]],
  ["Growth", "For growing teams", "$249", "$2,689", "Up to 5 users", ["Everything in Starter", "Automated follow-ups", "Custom pipelines", "Invoices and payments", "File manager", "Advanced reports"]],
  ["Pro", "For established sales teams", "$399", "$4,309", "Up to 10 users", ["Everything in Growth", "AI Sales Rep", "WhatsApp, text and calls", "Workflow automation", "Advanced permissions", "Dedicated account manager"]],
];
const pricing = `${hero("Pricing", "Sales CRM pricing. *Try it for 14 days.*", "Choose the plan that fits your team today. You can move up, move down or cancel.", "dashboard", "ZODO dashboard with revenue, new leads, deals won, assignments and the calendar")}
<section class="pricing band"><div class="wrap"><header class="head"><h2>Three plans</h2><p class="lead">Prices are in Canadian dollars, before tax.</p></header>
<div class="pick"><div class="switch" role="group" aria-label="Billing"><button type="button" data-bill="month" aria-pressed="true">Monthly</button><button type="button" data-bill="year" aria-pressed="false">Yearly</button></div></div>
<div class="plans">${PLANS.map(([name, who, month, year, users, list], i) => `<div class="plan${i === 2 ? " best" : ""}"><h3>${name}</h3><p>${who}</p><p class="price"><span data-month="${month}" data-year="${year}">${month}</span> <small data-month="a month" data-year="a year">a month</small></p><p><strong>${users}</strong></p><ul>${list.map((x) => `<li>${x}</li>`).join("")}</ul><a class="btn${i === 2 ? "" : " line"}" href="/signup">Start free</a></div>`).join("")}</div>
<p class="more-users">More than 10 people, or a process of your own? <a class="more" href="/book-demo">Talk to us about Enterprise</a></p></div></section>
${faq([["Can I change my plan later?", "Yes. You can move up, move down or cancel."], ["Is there a setup fee?", "No."], ["What happens after 14 days?", "You choose a plan to carry on. If you don’t, you aren’t charged."], ["Are WhatsApp, text and call costs included?", "The feature is included in Pro. The provider’s charge for each message or minute goes to your own provider account."]])}
${close("Not sure which one?", "Tell us how your team works and we’ll suggest a plan.")}`;

/* ---------- security: every line was checked in the code ---------- */
const security = `${hero("Security", "How ZODO looks after *your data*", "What we do to protect your customer records, in plain words.", "roles", "Team roles in ZODO: admin, employee, manager, owner and viewer, each with its own access")}
${index("What’s in place", [
  ["Passwords", "Your password is stored as a one-way hash (bcrypt). Nobody at ZODO can read it."],
  ["Connected accounts", "The passwords and keys for your mailbox and message providers are encrypted before they’re saved."],
  ["Roles", "Give each person a role. They see and change only what that role allows."],
  ["Activity log", "See who changed what, and export the log when you need it."],
  ["Nightly copies", "Every night the database and files are copied to separate storage and checked. We keep the newest 30 copies."],
  ["Your data stays yours", "Export your leads to a CSV file, up to 5,000 at a time."]])}
<section class="show band grey"><div class="wrap even"><div class="txt"><h2>What you can do</h2><p class="lead">Most problems start with a shared password. These four habits help.</p><p>Something looks wrong? Write to <a href="mailto:support@zodo.ca">support@zodo.ca</a>.</p></div>
<ul class="ticks"><li>${icon("check", "tick")}Give everyone their own login</li><li>${icon("check", "tick")}Use a password you don’t use anywhere else</li><li>${icon("check", "tick")}Remove people on the day they leave</li><li>${icon("check", "tick")}Look at the activity log now and then</li></ul></div></section>
<div class="band"></div>${close("Questions before you start?", "Ask us in a demo and we’ll show you the settings.")}`;

export const FEATURE_NAMES = new Map(FEATURES.map(([slug, name]) => [`/features/${slug}`, name]));
export const pages = [
  { route: "/", title: "Sales CRM for Canadian small businesses | ZODO Sales", desc: "ZODO Sales gives every lead an owner, every deal a next step and every invoice a reminder. A sales CRM for Canadian small businesses. Free for 14 days.", body: home },
  { route: "/features", title: "Sales CRM features | ZODO Sales", desc: "See what ZODO Sales does: automation, AI Sales Rep, WhatsApp and calls, leads, deals, booking, proposals and invoices.", body: features },
  { route: "/features/automation", title: "Sales automation software | ZODO Sales", desc: "38 ready-made rules for leads, deals, proposals and invoices. ZODO makes the task, sends the reminder and tells the right person. No code.", body: automation },
  { route: "/features/ai-sales-rep", title: "AI Sales Rep that follows up your leads | ZODO Sales", desc: "An AI sales rep that writes to your leads, reads the replies, books meetings and hands over the ready ones. Approve each email or let it run.", body: ai },
  { route: "/features/whatsapp-sms-calls", title: "WhatsApp CRM with text and AI calls | ZODO Sales", desc: "Answer leads on WhatsApp, by text and by phone. ZODO replies from your own notes, books the meeting and saves the conversation on the lead.", body: messages },
  { route: "/features/leads", title: "Lead management software | ZODO Sales", desc: "Collect leads from forms, spreadsheets and other tools. ZODO flags duplicates, scores each lead, gives it an owner and makes the follow-up task.", body: leads },
  { route: "/features/deals", title: "Sales pipeline software with forecast | ZODO Sales", desc: "See every deal, its value and its next step on one board. Move a deal and ZODO prepares the meeting, task or follow-up. Forecast included.", body: deals },
  { route: "/features/meeting-booking", title: "Meeting booking page with reminders | ZODO Sales", desc: "Share one link. Customers choose a free time, get a confirmation and two reminders, and can move the meeting themselves. No double bookings.", body: meetings },
  { route: "/features/proposals", title: "Online proposals and e-signatures | ZODO Sales", desc: "Send proposals and contracts by link, see when they’re opened and get them signed online. ZODO follows up when a customer goes quiet.", body: proposals },
  { route: "/features/invoices", title: "Invoicing software with reminders | ZODO Sales", desc: "Send invoices, remind customers before and after the due date, record payments and keep your books in step, with Canadian taxes added up.", body: invoices },
  { route: "/security", title: "Security and your data | ZODO Sales", desc: "How ZODO Sales protects your customer records: hashed passwords, encrypted connections, roles, an activity log and nightly copies.", body: security },
  { route: "/pricing", title: "Sales CRM pricing in Canadian dollars | ZODO Sales", desc: "ZODO Sales plans start at $149 a month. Compare Starter, Growth and Pro, monthly or yearly, and try it free for 14 days.", body: pricing },
];
