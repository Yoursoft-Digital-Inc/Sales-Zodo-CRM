// The middle of the home page, between the live hero and the live footer.
// Each section explains one thing and has one animation: it plays once, then rests on the finished picture.
import { readFileSync } from "node:fs";
import { icon, flows, TALKS } from "./demos.mjs";
import { screen } from "./screen.mjs";

const again = '<button class="again" type="button">Play again</button>';
const more = (href, text) => `<a class="more" href="${href}">${text}</a>`;
const head = (pill, h, lead) => `<header class="head">${pill ? `<span class="pill">${pill}</span>` : ""}<h2>${h}</h2><p class="lead">${lead}</p></header>`;
const SIGNATURE = "M14 66C24 20 34 14 38 60 48 18 58 12 64 62 76 44 92 40 90 56 88 70 74 66 82 54 92 40 100 60 108 52 116 42 122 44 118 62 112 84 104 82 112 70 124 52 136 46 146 50 158 44 160 62 150 62M206 26C176 14 164 66 196 64 214 62 222 24 224 20 218 60 222 66 230 54 238 42 246 48 244 62 256 58 262 46 254 44 244 46 248 66 264 60 274 52 278 44 280 62 288 42 300 40 302 62";
// A sound wave drawn from a fixed list, so every build looks the same.
const wave = (bars, height, className = "") => {
  const size = (i) => Math.round(height * (.2 + .8 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * .43 + .6))));
  return `<svg class="${className}" viewBox="0 0 ${bars * 8} ${height}" preserveAspectRatio="none" aria-hidden="true">${Array.from({ length: bars }, (_, i) => { const h = Math.max(6, size(i)); return `<rect x="${i * 8 + 2}" y="${(height - h) / 2}" width="4" height="${h}" rx="2"/>`; }).join("")}</svg>`;
};

/* ---------- the line under the hero ---------- */
const LEAF = readFileSync(new URL("../reference/proudly-canadian-90px.svg", import.meta.url), "utf8").match(/<path d="(M71 48\.8[^"]+)"/)[1];
export const leaf = `<svg class="leaf" viewBox="28 24 45 52" aria-hidden="true"><path d="${LEAF}"/></svg>`;
const strip = `<div class="wrap"><ul class="strip"><li class="proud">${leaf}Proudly Canadian</li><li>Customer records stored in Canada</li><li>Free for 14 days, no credit card</li></ul></div>`;

/* ---------- one lead, all the way to paid ---------- */
const PIPE = [
  ["form", `<p class="cap">Mon 10:05 am, website form</p><b>Maya Chen</b><span class="field">Birchwood Dental</span><span class="field">New reception area</span>`],
  ["bubble", `<p>${icon("whatsapp-logo")}Hi Maya. How big is the space, and when do you need it?</p><p class="cap">Mon 2:12 pm, AI Sales Rep</p>`],
  ["strip-call", `<p class="cap">${icon("phone")}Tue 9:30 am, AI Sales Rep</p>${wave(24, 34)}<b>“Yes, book it.”</b>`],
  ["leaf-day", `<div class="day-no"><small>MON</small>28</div><div><b>Showroom visit</b><p>11:00 am</p><p class="cap">Booked by the AI Sales Rep</p></div>`],
  ["offer", `<b>Reception refit</b><p>$9,492</p><div class="sig"><svg viewBox="0 0 320 90" aria-hidden="true"><path d="${SIGNATURE}"/></svg><i></i></div><p class="cap">You sent it, Maya signed</p>`],
  ["slip", `<p class="row-s"><b>Invoice</b><span class="paid">Paid</span></p><p>$9,492</p><p class="cap">You recorded the payment. The reminders stopped.</p>`],
];
const NAMES = ["New lead", "WhatsApp", "AI call", "Meeting", "Proposal", "Invoice"];
const pipeline = `<section class="dots pipeline"><div class="wrap">${head("From lead to paid", "ZODO runs your pipeline, from new lead to paid", "Maya wants a new reception area. ZODO answers her, calls her, books the visit and sends the reminders. You set the price and do the work.")}
<div class="pipe play"><span class="line" aria-hidden="true"><i></i></span><ol>${PIPE.map(([kind, body], i) => `<li style="--k:${i}"><span class="dot" aria-hidden="true"></span><strong class="st">${NAMES[i]}</strong><div class="obj ${kind}">${body}</div></li>`).join("")}</ol><span class="rider" aria-hidden="true"><span><i>MC</i>Maya Chen</span></span></div>
<div class="under">${again}${more("/product", "See how ZODO works")}</div></div></section>`;

/* ---------- WhatsApp ---------- */
const [, chatIcon, lines] = TALKS.whatsapp;
const whatsapp = `<section class="show band home-chat"><div class="wrap"><div class="txt"><h2>Leads get an answer on WhatsApp</h2><p class="lead">The AI Sales Rep replies from the notes you wrote about your business. It asks what you need to know, then offers a free time.</p><ul><li>Stops when someone opts out</li><li>Asks you when it doesn’t know</li><li>You can take over at any time</li></ul><p>${more("/features/whatsapp-sms-calls", "See WhatsApp, text and calls")}</p>${again}</div>
<div class="talk dots"><div class="chat" style="--n:${lines.length}"><div class="phone"><p class="who">${icon(chatIcon)}<span>Maya Chen<small>WhatsApp</small></span></p><ul>${lines.map(([side, text], j) => `<li class="${side}" style="--i:${j}"><span class="skip">${side === "in" ? "Maya" : "ZODO"}: </span>${text}</li>`).join("")}</ul></div><div class="notes"><p class="aside">${icon("book-open")}Written from your business notes</p><p class="saved">${icon("check", "tick")}<span>The call is booked, and the chat is on Maya’s lead.</span></p></div></div></div></div></section>`;

/* ---------- AI calls ---------- */
export const callCard = `<div class="callcard play"><p class="caller"><i>MC</i><span><b>Maya Chen</b><small>AI assistant calling, Tuesday 9:30 am</small></span></p>
<div class="wave">${wave(64, 72)}<div class="heard"><div>${wave(64, 72)}</div></div></div>
<div class="said"><ul>${TALKS.call[2].map(([side, text], i) => `<li style="--i:${i}"><b>${side === "in" ? "Maya" : "AI assistant"}</b>${text}</li>`).join("")}</ul><div class="sum"><b>Summary</b><p>Maya wants a reception area. Visit booked, Monday at 11:00.</p></div></div></div>`;
const calls = `<section class="show flip band grey"><div class="wrap"><div class="txt"><h2>An AI agent that calls your leads</h2><p class="lead">It says it is an AI assistant, asks your questions and books a time. After the call, you get a summary and the full transcript.</p><p>${more("/features/whatsapp-sms-calls", "See how calls work")}</p>${again}</div>${callCard}</div></section>`;

/* ---------- the working day ---------- */
const DAY = [
  ["8:30 am", 0, "Answers Leila’s question on WhatsApp"],
  ["9:10 am", 1, "Gives Sam a new lead, because he has the fewest open"],
  ["9:30 am", 0, "Calls Maya and saves the summary"],
  ["10:15 am", 2, "Decide on a discount the AI asked about"],
  ["11:40 am", 0, "Books Tom into a free time"],
  ["1:00 pm", 1, "Reminds Nina that an invoice is due soon"],
  ["3:20 pm", 2, "Call Ben, who asked for a person"],
];
const LANES = ["AI Sales Rep", "Automation rules", "You"];
const day = `<section class="band"><div class="wrap">${head("AI agents", "AI agents that work through the day with you", "The AI Sales Rep talks to your leads. Automation rules do the paperwork around it. You see what needs you.")}
<div class="day play"><table><thead><tr><th scope="col">Time</th>${LANES.map((lane) => `<th scope="col">${lane}</th>`).join("")}</tr></thead><tbody>${DAY.map(([time, lane, text], i) => `<tr style="--i:${i}"><th scope="row">${time}</th>${LANES.map((name, k) => (k === lane ? `<td data-lane="${name}"><span>${text}</span></td>` : "<td></td>")).join("")}</tr>`).join("")}</tbody></table><i class="now" aria-hidden="true"></i></div>
<div class="under">${again}${more("/features/ai-sales-rep", "Meet the AI Sales Rep")}</div></div></section>`;

/* ---------- the CRM itself ---------- */
const SLIDES = [
  ["Leads", "a-teal", "Every lead has an owner", "Duplicates are flagged and leads are scored out of 100.", "/features/leads", "leads", "Lead list in ZODO: Maya Chen of Birchwood Dental has just arrived at the top"],
  ["Deals", "a-blue", "Every deal has a next step", "Move a card and the next task is ready.", "/features/deals", "pipeline", "Sales pipeline in ZODO: the reception refit moves to Demo completed"],
  ["Proposals", "a-orange", "Signed online", "See when a proposal is opened, and when it’s signed.", "/features/proposals", "proposals", "Proposal list in ZODO: a sent proposal changes to accepted"],
  ["Invoices", "a-green", "Reminders before and after the due date", "They stop when a payment is recorded.", "/features/invoices", "invoices", "Invoice list in ZODO: an overdue invoice changes to paid"],
];
const crm = `<section class="band story" id="solutions"><div class="wrap">${head("The CRM", "Everything lands in one CRM", "Leads, deals, proposals and invoices share one history for each customer.")}
<div class="steps seg" role="group" aria-label="Choose a screen"><i class="thumb" aria-hidden="true"></i>${SLIDES.map(([tab], i) => `<button type="button"${i ? "" : ' aria-current="step"'}>${tab}</button>`).join("")}</div>
<div class="track" tabindex="0" role="region" aria-label="Screens of the CRM">${SLIDES.map(([tab, colour, h, text, href, name, alt]) => `<article class="slide ${colour}"><div><h3>${h}</h3><p>${text}</p><p>${more(href, `See ${tab.toLowerCase()}`)}</p></div>${screen(name, alt)}</article>`).join("")}</div>
<p class="also">Also in ZODO: <a href="/features/automation">automation</a>, <a href="/features/meeting-booking">meeting booking</a> and <a href="/features">everything else</a>. New here? Read the <a href="/tutorials">tutorials</a> or the <a href="/blog">blog</a>.</p></div></section>`;

/* ---------- stored in Canada ---------- */
export const canada = `<section class="band home-canada"><div class="wrap"><div class="dots stored"><div class="txt"><h2>Your customer records are stored on servers in Canada</h2><p class="lead"><a href="/about">ZODO is a Canadian company</a>. Each person on your team sees only what their role allows.</p><p>${more("/security", "How we look after your data")}</p></div>
<div class="record play" role="img" aria-label="Maya Chen’s record, with a postmark that says Stored in Canada"><p><b>Maya Chen</b>Birchwood Dental</p><ul><li>Emails</li><li>Calls</li><li>Proposal</li><li>Invoice</li></ul><span class="mark">${leaf}<b>Stored in<br>Canada</b></span></div></div></div></section>`;

export const homeMiddle = [strip, pipeline, whatsapp, calls, day,
  `<div class="grey">${flows("38 automations, ready when you start", "Pick something that often slips. See what ZODO does about it.", ["quote", "bill", "deal", "lead"], more("/features/automation", "See all the automations"), "Automation")}</div>`,
  crm, canada].join("\n");

/* ---------- the live hero, with the two changes the owner asked for ---------- */
// The Canadian badge moves to the readable line under the hero, and the AI message becomes one even line under the button.
export const tuneHero = (html) => {
  const swap = (text, from, to) => { if (!from.test(text)) throw new Error(`The home hero changed: ${from}`); return text.replace(from, to); };
  html = swap(html, /<div class="hero-center-logo-card">\s*<img[^>]*proudly-canadian[^>]*>\s*<\/div>/, "");
  return swap(html, /<div class="hero-center-textai5">[\s\S]*?(?=\s*<\/div>\s*<\/div>\s*<\/section>)/, `<p class="hero-os">${icon("robot")}<span><strong>ZODO is an AI business operating system</strong>For small and mid-sized businesses across Canada.</span></p>`);
};
