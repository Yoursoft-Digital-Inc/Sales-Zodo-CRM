// The moving parts of the Sales site. Each one explains a single feature.
// Everything is readable with no script; site.js adds the play, one step after another.
import { readFileSync } from "node:fs";

// Phosphor Icons, bold weight, MIT licence (icons/LICENSE).
export const icon = (name, className = "") => readFileSync(new URL(`./icons/${name}.svg`, import.meta.url), "utf8")
  .replace("<svg ", `<svg class="ico ${className}" aria-hidden="true" `);
const tick = icon("check", "tick");
const again = '<button class="again" type="button">Play again</button>';

/* ---------- automation player: what happens, what ZODO does, what you get ---------- */
const FLOWS = {
  lead: { tab: "A new lead sits in the inbox", when: "10:05 am", what: "Maya asks for a price through your form.", note: "Three people could answer. Each thinks someone else did.",
    steps: [["Right away", "Duplicates are caught", "If Maya wrote before, the new request is marked.", "shield-check"],
      ["Right away", "She goes to one person", "The one with the fewest open leads.", "user-check"],
      ["Right away", "She gets a score out of 100", "A score of 75 or more adds a priority task.", "gauge"],
      ["Within a day", "A follow-up task is due", "On that person’s list, with Maya’s details attached.", "list-checks"]],
    out: "One person owns Maya’s request and knows when to reply." },
  deal: { tab: "The next step gets forgotten", when: "Tuesday", what: "You move Maya’s deal to “Demo scheduled”.", note: "The meeting, the prep and the follow-up are still in your head.",
    steps: [["Right away", "The meeting is on the calendar", "With Maya and the deal attached.", "calendar-check"],
      ["The day before", "Prep is on your list", "What to show, and what she asked for.", "list-checks"],
      ["Right away", "The confirmation email is drafted", "Read it, change it, send it.", "pencil-simple-line"],
      ["The day after", "The follow-up is due", "Then “Send proposal” is next.", "paper-plane-tilt"]],
    out: "Every deal has a next step, even in a busy week." },
  quote: { tab: "A proposal goes quiet", when: "Thursday", what: "You send Maya the proposal. Then nothing.", note: "You don’t want to pester her. You don’t want to lose her either.",
    steps: [["Right away", "The PDF is saved with her deal", "The same version she received.", "archive"],
      ["Day 1", "A follow-up task appears", "On the list of whoever owns the deal.", "list-checks"],
      ["Day 2", "The owner gets an alert", "If it still hasn’t been signed.", "bell-ringing"],
      ["She signs", "The hand-off starts", "The deal moves on and the team is told.", "handshake"]],
    out: "No proposal is left waiting because somebody forgot it." },
  bill: { tab: "An invoice isn’t paid", when: "Friday", what: "You send the final invoice.", note: "Asking for money is nobody’s favourite job.",
    steps: [["3 days before it’s due", "A polite reminder", "The invoice number, the amount and the due date.", "envelope-simple"],
      ["On the day", "A note that it’s due", "Before it can become late.", "envelope-simple"],
      ["3, 7 and 14 days late", "Three more reminders", "Spaced out, so you don’t have to be the one chasing.", "envelope-simple"],
      ["When it’s paid", "The reminders stop", "Your books are updated and a thank-you task appears.", "receipt"]],
    out: "You only pick up the phone for the few who really are late." },
  won: { tab: "The new customer is left waiting", when: "Monday", what: "You mark Maya’s deal “Won”.", note: "Everyone celebrates. Who tells the team that does the work?",
    steps: [["Right away", "Maya becomes a customer", "Her lead, contact and history move with her.", "user-focus"],
      ["Right away", "The first onboarding task is made", "So the handover starts the same day.", "list-checks"],
      ["Right away", "The owner is told", "With a link to the customer.", "bell-ringing"],
      ["In 30 days", "A check-in is due", "To see how she’s doing.", "calendar-check"]],
    out: "Maya’s first week as a customer starts on time." },
};
const flow = (id, hidden) => { const f = FLOWS[id]; return `<div class="flow" data-flow="${id}" style="--n:${f.steps.length}"${hidden ? " hidden" : ""}>
<div class="ev"><p class="part">What happens</p><p class="clock">${f.when}</p><h3>${f.what}</h3><p>${f.note}</p></div>
<div class="do"><p class="part">What ZODO does</p><ol>${f.steps.map(([when, step, detail, ic], i) => `<li style="--i:${i}">${icon(ic)}<span class="when">${when}</span><div><strong>${step}</strong><p>${detail}</p></div></li>`).join("")}</ol></div>
<div class="out"><div><p class="part">What you get</p>${tick}<p class="got">${f.out}</p></div></div>
</div>`; };
export const flows = (heading, lead, ids, foot = "", pill = "") => `<section class="band flows"><div class="wrap"><header class="head">${pill ? `<span class="pill">${pill}</span>` : ""}<h2>${heading}</h2><p class="lead">${lead}</p></header>
<div class="tabs" role="group" aria-label="Choose a problem">${ids.map((id, i) => `<button type="button" data-show="${id}" aria-pressed="${!i}">${FLOWS[id].tab}</button>`).join("")}</div>
${ids.map((id, i) => flow(id, i > 0)).join("")}<div class="under">${again}${foot}</div></div></section>`;

/* ---------- leads: every source, one owner ---------- */
const TEAM = [["Priya", ["Ben Walker", "Leila Haddad", "Owen Fraser"]], ["Sam", ["Daniel Osei"]], ["Alex", ["Tom Reid", "Nina Park"]]];
export const router = `<section class="show band grey router" data-router><div class="wrap"><div class="txt"><h2>Every lead gets one owner</h2>
<p class="lead">A new lead goes to the person with the fewest open ones. Send a few in and watch where they land.</p>
<div class="btns needs-js"><button class="btn" type="button" data-send>Send in a lead</button></div>
<p class="route-note" aria-live="polite">Maya Chen came from your website form. She goes to Sam, who had one open lead.</p></div>
<div class="desk"><ul class="sources"><li>${icon("globe")}Website form</li><li>${icon("plugs-connected")}Another tool, by webhook</li><li>${icon("upload-simple")}A file</li><li>${icon("keyboard")}Typed in</li></ul>
<div class="team">${TEAM.map(([who, leads]) => `<div class="mate" data-mate="${who}"><p>${who}</p><ul>${leads.map((l) => `<li>${l}</li>`).join("")}${who === "Sam" ? '<li class="new">Maya Chen</li>' : ""}</ul></div>`).join("")}</div></div></div></section>`;

/* ---------- deals: move the card, see what is prepared ---------- */
const MOVES = [
  ["Demo scheduled", "You agreed on a time with Maya.", [["calendar-check", "A one-hour meeting on the calendar"], ["list-checks", "“Prepare demo”, due the day before"], ["pencil-simple-line", "A confirmation email, ready for you to check"], ["list-checks", "“Follow up after demo”, due the day after"]]],
  ["Demo completed", "The demo went well.", [["list-checks", "“Send proposal”, due the next working day"], ["user-focus", "The deal’s next step says “Send proposal”"]]],
  ["Proposal sent", "Maya has the proposal.", [["list-checks", "“Follow up on proposal”, due in two working days"], ["archive", "The change is added to the deal’s history"]]],
  ["Won", "She said yes.", [["user-check", "Maya’s company becomes an active customer"], ["check", "Her lead is closed as won"], ["calendar-plus", "A follow-up date is set for 30 days from now"]]],
];
export const mover = `<section class="band mover"><div class="wrap"><header class="head"><h2>Move the card. The next step is ready.</h2><p class="lead"><span class="try">Choose a stage to see what ZODO prepares for you at that point.</span></p></header>
<div class="rail" role="group" aria-label="Deal stage">${MOVES.map(([stage], i) => `<button type="button" data-show="m${i}" aria-pressed="${!i}">${stage}</button>`).join("")}<span class="ride" aria-hidden="true"><b>Reception refit</b>Birchwood Dental</span></div>
${MOVES.map(([stage, line, made], i) => `<div class="made-list play" data-flow="m${i}" style="--n:${made.length}"${i ? " hidden" : ""}><h3>${line}</h3><ul>${made.map(([ic, text], j) => `<li style="--i:${j}">${icon(ic)}${text}</li>`).join("")}</ul></div>`).join("")}</div></section>`;

/* ---------- AI Sales Rep: pick the reply ---------- */
const REPLIES = [
  ["Yes, can we talk this week?", "It books the meeting", "It offers Maya three free times. She picks one and it goes in your calendar. The follow-up emails stop, and you get a short summary before you talk.", "calendar-check"],
  ["How long does delivery take?", "It answers from your notes", "“Most reception areas like yours take two to three weeks.” You wrote that in your business details, so it can say it. In approve-first mode you read the answer before it goes.", "book-open"],
  ["Can you do 20% off?", "It asks you", "There’s nothing about discounts in your notes, so it doesn’t make one up. You get the question.", "hand-palm"],
  ["Contact me on Friday", "It waits until Friday", "The next email is moved to Friday, inside your working hours.", "clock-countdown"],
  ["Please stop emailing me", "It stops for good", "Maya goes on your do-not-contact list and won’t get another sales email from the AI.", "prohibit"],
];
export const replies = `<section class="show band grey replies"><div class="wrap"><div class="txt"><h2>Pick Maya’s answer</h2><p class="lead">The AI Sales Rep reads each reply and decides what should happen next. <span class="try">Try one.</span></p>
<div class="says" role="group" aria-label="Maya’s reply">${REPLIES.map(([says], i) => `<button type="button" data-show="r${i}" aria-pressed="${!i}">${says}</button>`).join("")}</div></div>
<div class="answers" aria-live="polite">${REPLIES.map(([says, title, text, ic], i) => `<div class="answer play" data-flow="r${i}" style="--n:3"${i ? " hidden" : ""}><p class="bubble" style="--i:0"><span class="skip">Maya writes: </span>${says}</p><div class="verdict" style="--i:1">${icon(ic)}<h3>${title}</h3><p>${text}</p></div></div>`).join("")}</div></div></section>`;

/* ---------- WhatsApp, text messages and calls ---------- */
export const TALKS = {
  whatsapp: ["WhatsApp", "whatsapp-logo", [["in", "Hello, do you do reception areas for dental offices?"], ["out", "We do. How big is the space, and when would you like it finished?"], ["in", "About 400 sq ft, by March"], ["out", "Thanks, Maya. Would Tuesday at 9:30 work for a call, so we can price it?"], ["in", "Tuesday is good"]], "The meeting is booked, and the size and date are on Maya’s lead."],
  sms: ["Text message", "chat-circle-text", [["out", "Hi Maya, it’s Northline Office Co. Your showroom visit is tomorrow at 11:00. Reply STOP to opt out."], ["in", "Could we do a bit later?"], ["out", "Of course. Choose a new time with the link in your confirmation, and it will move."], ["in", "Done, 2:00. Thanks!"]], "The calendar has moved, and Alex can see the new time."],
  call: ["Phone call", "phone", [["out", "Hi Maya, this is the AI assistant at Northline Office Co. You asked about a reception area. Is now a good time?"], ["in", "Sure, but I only have a minute."], ["out", "Then I’ll be quick. Would you like a showroom visit on Monday at 11:00?"], ["in", "Yes, book it."]], "The visit is booked. A summary and the full transcript are saved on Maya’s lead."],
};
export const talks = `<section class="show band top chats"><div class="wrap"><div class="txt"><span class="label">WhatsApp, text and calls</span><h1>Answer <em>on WhatsApp, by text or by phone</em></h1><p class="lead">The AI Sales Rep talks to your customers on the channel they prefer. Watch three conversations.</p>
<div class="switch" role="group" aria-label="Choose a channel">${Object.entries(TALKS).map(([id, t], i) => `<button type="button" data-show="${id}" aria-pressed="${!i}">${t[0]}</button>`).join("")}</div>
<p>You can read every conversation and take over whenever you like. When the AI isn’t sure, it asks you.</p><div class="btns"><a class="btn" href="/signup">Start free for 14 days</a><a class="btn line" href="/book-demo">Book a demo</a></div>${again}</div>
<div class="talk dots">${Object.entries(TALKS).map(([id, [name, ic, lines, saved]], i) => `<div class="chat" data-flow="${id}" style="--n:${lines.length}"${i ? " hidden" : ""}><div class="phone"><p class="who">${icon(ic)}<span>Maya Chen<small>${name}</small></span></p><ul>${lines.map(([side, text], j) => `<li class="${side}" style="--i:${j}"><span class="skip">${side === "in" ? "Maya" : "ZODO"}: </span>${text}</li>`).join("")}</ul></div><p class="saved">${tick}<span>${saved}</span></p></div>`).join("")}</div></div></section>`;

/* ---------- booking: choose a time ---------- */
const TIMES = ["9:00 am", "10:00 am", "11:30 am", "1:30 pm", "2:30 pm", "4:00 pm"];
export const booking = `<section class="show band top booker" data-booker><div class="wrap"><div class="txt"><span class="label">Meeting booking</span><h1>Online meeting booking <em>for your customers</em></h1><p class="lead">Try it as a customer. Choose a time to visit Alex on Tuesday.</p>
<div class="times" role="group" aria-label="Free times on Tuesday">${TIMES.map((t, i) => `<button type="button" data-time="${t}" aria-pressed="${i === 1}">${t}</button>`).join("")}</div>
<p class="small ink">The times are an example. Nothing is really booked.</p><div class="btns"><a class="btn" href="/signup">Start free for 14 days</a><a class="btn line" href="/book-demo">Book a demo</a></div></div>
<div class="after play" style="--n:4" aria-live="polite"><h2>What happens next</h2><ol>
<li style="--i:0">${icon("prohibit")}<div><strong><span data-slot>10:00 am</span> is taken</strong><p>Nobody else can choose it, and it’s on Alex’s calendar.</p></div></li>
<li style="--i:1">${icon("envelope-simple")}<div><strong>You get a confirmation</strong><p>With a link to move or cancel the visit, and a file for your own calendar.</p></div></li>
<li style="--i:2">${icon("bell-ringing")}<div><strong>Monday, <span data-slot>10:00 am</span></strong><p>A reminder, one day before.</p></div></li>
<li style="--i:3">${icon("clock-countdown")}<div><strong>Tuesday, <span data-hour>9:00 am</span></strong><p>One more, an hour before.</p></div></li></ol></div></div></section>`;

/* ---------- proposal: sent, opened, signed ---------- */
export const signing = `<section class="show band top signing"><div class="wrap"><div class="txt"><span class="label">Proposals and contracts</span><h1>Online proposals: <em>see them opened, get them signed</em></h1><p class="lead">Maya opens a link, reads the proposal and signs in the browser. She doesn’t need an account.</p>
<ol class="trail play" style="--n:3"><li style="--i:0">${icon("paper-plane-tilt")}<div><strong>Sent</strong><p>You email her the link.</p></div></li><li style="--i:4">${icon("eye")}<div><strong>Viewed</strong><p>You see that she has opened it.</p></div></li><li style="--i:9">${icon("signature")}<div><strong>Signed</strong><p>The signed PDF is kept with the deal.</p></div></li></ol><div class="btns"><a class="btn" href="/signup">Start free for 14 days</a><a class="btn line" href="/book-demo">Book a demo</a></div>${again}</div>
<div class="paper play" style="--n:3" role="img" aria-label="Drawing of a proposal for a reception refit being signed by Maya Chen"><p class="sheet-h">Reception refit</p><p class="small">For Birchwood Dental</p>
<dl><div><dt>Reception desk</dt><dd>$4,800</dd></div><div><dt>Waiting area chairs</dt><dd>$2,400</dd></div><div><dt>Delivery and setup</dt><dd>$1,200</dd></div><div><dt>HST 13%</dt><dd>$1,092</dd></div><div class="sum"><dt>Total</dt><dd>$9,492</dd></div></dl>
<div class="signed"><svg viewBox="0 0 320 90" aria-hidden="true"><path pathLength="1" d="M14 66C24 20 34 14 38 60 48 18 58 12 64 62 76 44 92 40 90 56 88 70 74 66 82 54 92 40 100 60 108 52 116 42 122 44 118 62 112 84 104 82 112 70 124 52 136 46 146 50 158 44 160 62 150 62M206 26C176 14 164 66 196 64 214 62 222 24 224 20 218 60 222 66 230 54 238 42 246 48 244 62 256 58 262 46 254 44 244 46 248 66 264 60 274 52 278 44 280 62 288 42 300 40 302 62"/></svg><span>Maya Chen</span></div></div></div></section>`;

/* ---------- invoice: when it is paid decides what is sent ---------- */
const REMINDERS = [[-3, "3 days before", "A polite reminder"], [0, "Due day", "A note that it’s due"], [3, "3 days late", "A second reminder"], [7, "7 days late", "A third"], [14, "14 days late", "A last one"]];
const PAID = [["Early", -4, "Maya pays early. She never gets a reminder."], ["On the due day", 0, "Maya pays on the day. Two short notes were enough."], ["A week late", 8, "Maya pays eight days late. The last reminder is never sent."], ["Not yet", 99, "All five have gone out. Now it’s worth a phone call."]];
export const chasing = `<section class="band chasing" data-chasing><div class="wrap"><header class="head"><h2>When does Maya pay?</h2><p class="lead"><span class="try">Choose one.</span> The reminders stop as soon as the payment is recorded.</p></header>
<div class="tabs" role="group" aria-label="When Maya pays">${PAID.map(([label, day, text], i) => `<button type="button" data-paid="${day}" data-text="${text}" aria-pressed="${i === 2}">${label}</button>`).join("")}</div>
<ol class="days play" style="--n:5">${REMINDERS.map(([day, when, what], i) => `<li data-day="${day}" class="${day > 8 ? "off" : ""}" style="--i:${i}"><span class="dot">${icon("envelope-simple")}</span><strong>${when}</strong><p>${what}</p><em>${day > 8 ? "Not sent" : "Sent"}</em></li>`).join("")}</ol>
<p class="result" aria-live="polite">${tick}<span>${PAID[2][2]}</span></p></div></section>`;

/* ---------- one customer, one history: channel buttons pick out each part ---------- */
const HISTORY = [
  ["form", "globe", "Website form", "Mon 10:05", "“We’d like a new reception area. What would it cost?”"],
  ["email", "envelope-simple", "Email", "Mon 10:20", "First reply, approved by Alex."],
  ["whatsapp", "whatsapp-logo", "WhatsApp", "Mon 14:12", "“About 400 sq ft, by March.”"],
  ["call", "phone", "Phone call", "Tue 9:30", "Summary: budget confirmed, wants to see fabrics. The transcript is saved."],
  ["meeting", "calendar-check", "Meeting booked", "Tue 9:34", "Showroom visit, Monday at 11:00. It’s on Alex’s calendar."],
];
export const history = `<section class="show band grey history" data-history><div class="wrap"><div class="txt"><h2>Maya wrote, called and booked. <em>It’s one history.</em></h2><p class="lead">When a call ends, the summary, the transcript and the agreed time go on the lead. Nobody types it up.</p>
<div class="tabs needs-js" role="group" aria-label="Show a channel"><button type="button" data-channel="all" aria-pressed="true">Everything</button><button type="button" data-channel="email" aria-pressed="false">Email</button><button type="button" data-channel="whatsapp" aria-pressed="false">WhatsApp</button><button type="button" data-channel="call" aria-pressed="false">Calls</button></div></div>
<ol class="play" style="--n:5">${HISTORY.map(([id, ic, name, when, text], i) => `<li data-part="${id}" style="--i:${i}">${icon(ic)}<strong>${name}</strong><time>${when}</time><p>${text}</p></li>`).join("")}</ol></div></section>`;

/* ---------- leads: a list moves in ---------- */
const COLUMNS = [["Full name", "Name"], ["E-mail", "Email"], ["Firm", "Company"], ["Cell", "Phone"]];
export const importer = `<section class="show flip band importer"><div class="wrap"><div class="txt"><h2>Bring the list <em>you already have</em></h2><p class="lead">CSV, Excel, JSON or PDF. ZODO suggests which column is which, and you check it before anything is saved.</p><ul><li>Up to 1,000 leads or 10 MB in one file</li><li>Possible duplicates are pointed out first</li><li>Download a template if you’re starting fresh</li></ul>${again}</div>
<div class="sheet-in play rest" style="--n:6" role="img" aria-label="Example of an import: the columns of a spreadsheet are matched, one possible duplicate is found, and the leads are imported"><p style="--i:0">${icon("upload-simple")}customers-2025.xlsx</p><ul>${COLUMNS.map(([from, to], i) => `<li style="--i:${i + 1}">${from}${icon("arrow-right")}<b>${to}</b></li>`).join("")}<li class="flag" style="--i:5.5">${icon("warning-circle")}Ben Walker may already be in ZODO. Skip or keep?</li><li class="done" style="--i:7.5">${icon("check")}Checked and imported. Each lead has an owner.</li></ul></div></div></section>`;
