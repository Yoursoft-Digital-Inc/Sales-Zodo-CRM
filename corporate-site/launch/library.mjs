// Product tour, blog, tutorials, What's New and About. The articles themselves are in articles.mjs.
import { icon } from "./demos.mjs";
import { screen } from "./screen.mjs";
import { posts, tutorials, updates } from "./articles.mjs";

const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const top = (label, h1, lead) => `<section class="hero short"><div class="wrap"><div class="say"><span class="label">${label}</span><h1>${h1}</h1><p class="lead">${lead}</p></div></div></section>`;

/* ---------- product: the screens stack up while you read ---------- */
const CHAPTERS = [
  ["a-teal", "Capture", "Every enquiry lands in one list", "Your website form, a spreadsheet, a phone call or another tool. ZODO spots duplicates, scores each lead out of 100 and gives it to the person with the fewest open leads.", "leads", "Lead list in ZODO: Maya Chen of Birchwood Dental has just arrived at the top", [["leads", "Leads"]]],
  ["a-violet", "Reply", "The AI Sales Rep answers and follows up", "It writes by email, WhatsApp and text, phones the people who agreed to a call, and books a time that’s free. You decide what it may do alone.", "ai-approve", "Email drafted by the AI in ZODO: a pointer presses Approve and send", [["ai-sales-rep", "AI Sales Rep"], ["whatsapp-sms-calls", "WhatsApp, text and calls"], ["meeting-booking", "Meeting booking"]]],
  ["a-blue", "Close", "Each deal knows its next step", "Move a deal and ZODO makes the task that comes after. Send the proposal from the same page, see when it’s opened and get it signed online.", "pipeline", "Sales pipeline in ZODO: the reception refit moves to Demo Completed", [["deals", "Deals and forecast"], ["proposals", "Proposals and contracts"]]],
  ["a-green", "Bill", "The invoice does its own reminding", "Customers hear from you before and after the due date. Record the payment once, the reminders stop and the books are up to date.", "invoices", "Invoice list in ZODO: a payment is recorded and the overdue invoice becomes paid", [["invoices", "Invoices and bookkeeping"]]],
  ["a-orange", "Your day", "You start the morning with a list", "Tasks, calls and visits from every lead and deal are in one place. The small steps in between are done by automation rules.", "tasks", "Task board in ZODO: a task moves from In progress to Done", [["automation", "Automation"]]],
];
export const product = ({ img, close, trust }) => `${top("Product", "One sales CRM, <em>from the first enquiry to the last payment</em>", "Follow a week of sales through ZODO. Five chapters, with the real screens.").replace("</p></div></div>", '</p><div class="btns"><a class="btn" href="/signup">Start free for 14 days</a><a class="btn line" href="/book-demo">Book a demo</a></div></div></div>')}
<section class="tour"><div class="wrap">${CHAPTERS.map(([colour, name, h, text, shot, alt, links], i) => `<div class="chapter ${colour}" style="--r:${i + 1}"><p class="step">${name}</p><h2>${h}</h2><p class="lead">${text}</p><p class="go">${links.map(([slug, label]) => `<a class="more" href="/features/${slug}">${label}</a>`).join("")}</p></div><div class="shot ${colour}" style="--r:${i + 1}">${screen(shot, alt)}</div>`).join("\n")}</div></section>
<section class="band grey a-grape"><div class="wrap"><header class="head"><h2>The same work <em>on your phone</em></h2><p class="lead">ZODO runs in your phone’s browser. There’s nothing to install.</p></header><div class="fan play">${[["phone-leads", "The lead list on a phone"], ["phone-deals", "The sales pipeline on a phone"], ["phone-tasks", "The task list on a phone"]].map(([name, alt], i) => `<div class="phone" style="--i:${i}">${img(name, alt)}</div>`).join("")}</div></div></section>
<section class="band"><div class="wrap starts"><h2>Getting started</h2><ol><li><h3>Try it free for 14 days</h3><p>You don’t need a credit card.</p></li><li><h3>Bring your data</h3><p>We move your data in for free, or you <a href="/tutorials/import-leads">import your leads yourself</a> from a file.</p></li><li><h3>Learn one thing at a time</h3><p>Most <a href="/tutorials">tutorials</a> take about ten minutes.</p></li></ol></div></section>
${close("See your own week in ZODO.", trust)}`;

/* ---------- blog ---------- */
const PICTURES = { "how-fast-to-answer-a-new-lead": ["leads-after", "Lead list in ZODO with a new lead at the top"] };
const withSlashes = (html) => html.replace(/href="(\/[^"#]*[^/"#])"/g, 'href="$1/"');
const blog = ({ img }) => { const [first, ...rest] = posts, [name, alt] = PICTURES[first.slug]; return `${top("Blog", "Sales advice <em>for small teams</em>", "Short, practical articles about answering leads, following up and choosing tools.")}
<section class="reads"><div class="wrap"><article class="lead-read a-teal"><a class="crop" href="/blog/${first.slug}" tabindex="-1" aria-hidden="true">${img(name, alt, true)}</a><div><p class="meta">${first.category}, ${first.minutes} minute read</p><h2><a href="/blog/${first.slug}">${first.title}</a></h2><p class="lead">${first.desc}</p></div></article>
<ul>${rest.map((p) => `<li><p class="meta">${p.category}, ${p.minutes} minute read</p><h2><a href="/blog/${p.slug}">${p.title}</a></h2><p>${p.desc}</p></li>`).join("")}</ul>
<p class="next-door">Want to learn ZODO itself? <a class="more" href="/tutorials">Go to the tutorials</a></p></div></section>`; };
const NAMES = { "/features/leads": "how ZODO handles leads", "/features/automation": "the automations in ZODO", "/features/whatsapp-sms-calls": "WhatsApp, text and calls in ZODO", "/features/ai-sales-rep": "the AI Sales Rep", "/features/deals": "deals in ZODO", "/features/proposals": "proposals in ZODO", "/features/invoices": "invoices in ZODO", "/features/meeting-booking": "meeting booking in ZODO" };
const NAME = (href) => NAMES[href.replace(/\/$/, "")] ?? "what ZODO does";
const more = (list, here, base) => { const at = list.findIndex((x) => x.slug === here), next = [1, 2].map((n) => list[(at + n) % list.length]); return `<nav class="read-next" aria-label="Read next"><h2>${base === "blog" ? "Read next" : "Next tutorials"}</h2><ul>${next.map((x) => `<li><a href="/${base}/${x.slug}">${x.title}</a><span>${x.minutes} minutes</span></li>`).join("")}</ul></nav>`; };
const post = (p) => `<article class="read"><header><p class="crumb"><a href="/blog">Blog</a> / ${p.category}</p><h1>${p.title}</h1><p class="meta"><time datetime="${p.date}">${day(p.date)}</time>, ${p.minutes} minute read. By the ZODO team.</p></header>
<div class="prose">${withSlashes(p.html)}</div>
<aside class="ad"><p>ZODO can help with this part.</p><a class="btn" href="${p.feature}">See ${NAME(p.feature)}</a></aside>${more(posts, p.slug, "blog")}</article>`;

/* ---------- tutorials ---------- */
const STEP_SHOTS = {
  "import-leads": [1, "step-import", "The Import leads window in ZODO, with a field to choose a file"],
  "lead-form-on-your-website": [1, "step-form", "The form builder in ZODO, with form details on the left and field settings on the right"],
  "set-up-your-pipeline": [1, "step-deal", "The Create Deal window in ZODO, with account, stage, owner and next step"],
  "connect-your-mailbox": [1, "step-mailbox", "Email settings in ZODO, with fields for the mail server"],
  "ai-sales-rep-with-approval": [-1, "ai-approve", "An email drafted by the AI in ZODO, with buttons to approve or edit it"],
  "publish-your-booking-page": [1, "hours", "Booking settings in ZODO: working days, hours and meeting length"],
  "send-a-proposal-for-signature": [-1, "proposals", "Proposal list in ZODO, with the status of each proposal"],
  "send-an-invoice-and-record-a-payment": [-1, "invoices", "Invoice list in ZODO, with what is paid and what is still open"],
};
const lessons = () => `${top("Tutorials", "Learn ZODO <em>one job at a time</em>", "Follow the steps with your own data. Most take about ten minutes.")}
<section class="lessons"><div class="wrap"><ol>${tutorials.map((t) => `<li><a href="/tutorials/${t.slug}"><h2>${t.title}</h2><p>${t.desc}</p><span>${t.minutes} minutes</span>${icon("arrow-right")}</a></li>`).join("")}</ol><p class="next-door">Stuck on something? Write to <a href="mailto:support@zodo.ca">support@zodo.ca</a> and we’ll help.</p></div></section>`;
const lesson = (t, { img }) => { const [at, name, alt] = STEP_SHOTS[t.slug], place = at < 0 ? t.steps.length + at : at;
  return `<article class="read lesson"><header><p class="crumb"><a href="/tutorials">Tutorials</a></p><h1>${t.title}</h1><p class="lead">${t.desc}</p><p class="meta">About ${t.minutes} minutes, ${t.steps.length} steps</p></header>
<ol class="todo">${t.steps.map((s, i) => `<li><h2>${s.h}</h2><p>${s.p}</p>${i === place ? `<figure>${img(name, alt)}</figure>` : ""}</li>`).join("")}</ol>
<p class="tip"><strong>Tip</strong> ${t.tip}</p>
<aside class="ad"><p>Want the bigger picture?</p><a class="btn" href="${t.feature}">See ${NAME(t.feature)}</a></aside>${more(tutorials, t.slug, "tutorials")}</article>`; };

/* ---------- what's new ---------- */
const news = () => `${top("What’s New", "What’s new <em>in ZODO Sales</em>", "The changes you’ll notice, newest first.")}
<section class="news"><div class="wrap">${updates.map(({ month, items }) => `<section><h2>${month}</h2><ul>${items.map((x) => `<li><span class="tag${x.type === "New" ? " new" : ""}">${x.type}</span><div><h3>${x.title}</h3><p>${x.text}</p>${x.feature ? `<p><a class="more" href="${x.feature}">See ${NAME(x.feature)}</a></p>` : ""}</div></li>`).join("")}</ul></section>`).join("")}</div></section>`;

/* ---------- about: the story from the page before this one ---------- */
const about = ({ canada, close, trust }) => `${top("About us", "The Canadian company <em>behind ZODO Sales</em>", "ZODO is made by YourSoftDigital, a Canadian software company.")}
<section class="band story-of"><div class="wrap index"><h2>How it started</h2><div class="prose"><p>YourSoftDigital was founded in 2021 with a simple idea: technology should be powerful, easy to reach and built around what a business really needs.</p><p>Small and mid-sized companies often run their sales from an inbox, a spreadsheet and somebody’s memory. The work gets done, but too much of the day goes into carrying details from one place to the next.</p><p>ZODO brings that work together. Leads, deals, proposals, invoices and the conversations around them share one history, and the AI and the automation rules take care of the steps in between.</p></div></div></section>
${canada.replace('<a href="/about">ZODO is a Canadian company</a>', "ZODO is a Canadian company")}
<section class="band"><div class="wrap index"><h2>Get in touch</h2><dl><div><dt>Sales and support</dt><dd><a href="mailto:support@zodo.ca">support@zodo.ca</a></dd></div><div><dt>See it live</dt><dd><a href="/book-demo">Book a 30-minute demo</a> and bring your real questions.</dd></div><div><dt>Work with us</dt><dd><a href="/contact?intent=careers">Tell us what you’d like to do</a>. We read every message.</dd></div></dl></div></section>
${close("See what we’re building.", trust)}`;

// Search results cut titles at about 60 characters, so long ones go without the name.
const titled = (title, name) => (title.length + name.length + 3 > 62 ? title : `${title} | ${name}`);
export const libraryPages = (tools) => [
  { route: "/product", title: "Sales CRM product tour | ZODO Sales", desc: "Follow a week of sales through ZODO: capture leads, reply with AI, close deals, send invoices and plan your day. Real screens, five short chapters.", body: product(tools) },
  { route: "/blog", title: "Sales blog for small teams | ZODO Sales", desc: "Practical articles for small Canadian businesses about answering leads, following up, WhatsApp consent, choosing a CRM and working with AI.", body: blog(tools) },
  ...posts.map((p) => ({ route: `/blog/${p.slug}`, title: titled(p.title, "ZODO Sales"), desc: p.desc, body: post(p), trail: [["Blog", "/blog"], [p.title, `/blog/${p.slug}`]], article: p })),
  { route: "/tutorials", title: "ZODO Sales tutorials | Learn the CRM step by step", desc: "Short step-by-step tutorials for ZODO Sales: import leads, build a form, set up your pipeline, connect your mailbox, send proposals and invoices.", body: lessons() },
  ...tutorials.map((t) => ({ route: `/tutorials/${t.slug}`, title: titled(t.title, "ZODO tutorial"), desc: t.desc, body: lesson(t, tools), trail: [["Tutorials", "/tutorials"], [t.title, `/tutorials/${t.slug}`]] })),
  { route: "/whats-new", title: "What’s new in ZODO Sales", desc: "The latest changes in ZODO Sales, newest first: AI Sales Rep, WhatsApp, text and calls, meeting booking, better invoices and more.", body: news() },
  { route: "/about", title: "About us | ZODO Sales", desc: "ZODO is made by YourSoftDigital, a Canadian software company founded in 2021. Read why we built a sales CRM for small and mid-sized businesses.", body: about(tools) },
];
