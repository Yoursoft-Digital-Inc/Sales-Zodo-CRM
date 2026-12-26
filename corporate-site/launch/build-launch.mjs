// Builds the Sales launch site on top of the older public pages.
// build.mjs calls this last, so these pages replace the older versions of the same addresses.
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tuneHero } from "./home.mjs";
import { pages, FEATURE_NAMES, COLOURS } from "./pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = "https://sales.zodo.ca";
const ASSETS = "/zodo-site/assets/launch";
const LASTMOD = "2026-12-26";
const fonts = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">';

// Older addresses that people and search engines may still have.
export const movedPages = new Map([
  ["/solutions", "/features"],
  ["/demo", "/book-demo"],
  ["/product/job-management", "/features/deals"],
  ["/product/customer-crm", "/features/leads"],
  ["/product/proposals", "/features/proposals"],
  ["/product/invoicing", "/features/invoices"],
  ["/product/mobile-app", "/product"],
]);
export const launchPages = [...pages.map((page) => page.route), "/book-demo", "/contact"];
// The two legal pages keep their text. Only links to moved pages change.
const keptPages = ["/privacy-policy", "/terms-of-service"];
const relink = (html) => html
  .replace(/href="\/solutions\/?"/g, 'href="/features/"')
  .replace(/href="\/#integrations"/g, 'href="/features/#integrations"')
;

const escape = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const strip = (html) => html.replace(/<[^>]+>/g, "").trim();
const SHORT = { "/features": "Features", "/product": "Product", "/blog": "Blog", "/tutorials": "Tutorials", "/whats-new": "What’s New", "/pricing": "Pricing", "/about": "About", "/security": "Security" };
const structuredData = ({ route, title, body, trail: ownTrail, article }) => {
  const graph = [];
  if (route === "/") {
    graph.push({ "@type": "Organization", "@id": "https://www.zodo.ca/#organization", name: "ZODO", url: "https://www.zodo.ca/", logo: `${SITE}/zodo-site/assets/zodofavicon512by512gg.svg`, email: "support@zodo.ca" });
    graph.push({ "@type": "WebSite", name: "ZODO Sales", url: `${SITE}/`, publisher: { "@id": "https://www.zodo.ca/#organization" } });
    graph.push({ "@type": "SoftwareApplication", name: "ZODO Sales CRM", applicationCategory: "BusinessApplication", operatingSystem: "Web browser", url: `${SITE}/`, publisher: { "@id": "https://www.zodo.ca/#organization" } });
  } else {
    const trail = [["ZODO Sales", "/"], ...(ownTrail ?? (FEATURE_NAMES.has(route) ? [["Features", "/features"], [FEATURE_NAMES.get(route), route]] : [[SHORT[route] ?? title.split(" | ")[0], route]]))];
    graph.push({ "@type": "BreadcrumbList", itemListElement: trail.map(([name, href], index) => ({ "@type": "ListItem", position: index + 1, name, item: SITE + (href === "/" ? "/" : `${href}/`) })) });
  }
  if (article) graph.push({ "@type": "BlogPosting", headline: article.title, description: article.desc, datePublished: article.date, dateModified: article.date, inLanguage: "en-CA", mainEntityOfPage: `${SITE}${route}/`, image: `${SITE}${ASSETS}/share.jpg`, author: { "@type": "Organization", name: "ZODO", url: "https://www.zodo.ca/" }, publisher: { "@type": "Organization", "@id": "https://www.zodo.ca/#organization", name: "ZODO", url: "https://www.zodo.ca/" } });
  const questions = [...body.matchAll(/<summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p>/g)];
  if (questions.length) graph.push({ "@type": "FAQPage", mainEntity: questions.map(([, q, a]) => ({ "@type": "Question", name: strip(q), acceptedAnswer: { "@type": "Answer", text: strip(a) } })) });
  return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c")}</script>`;
};

const noScript = "<noscript><style>.navbar .hamburger,.steps,.next,.again,.tabs,.needs-js,.says,.times,.rail,.panel form,.bd-booking-progress,.switch,.pick,.ride,.try{display:none!important}.flow[hidden],.chat[hidden],.made-list[hidden],.answer[hidden]{display:grid!important;margin-top:20px}</style></noscript>";
// The site's own header and footer, taken from an older page, with only the styles that they need.
const cssBlocks = (css) => {
  const blocks = []; let depth = 0, start = 0, open = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "{" && !depth++) open = i;
    else if (css[i] === "}" && !--depth) { blocks.push([css.slice(start, open).trim(), css.slice(open + 1, i)]); start = i + 1; }
    else if (css[i] === ";" && !depth) start = i + 1;
  }
  return blocks;
};
const selectorList = (text) => text.split(/,(?![^(]*\))/).map((part) => part.trim());
const frameCss = (css, names) => {
  const keep = (selector) => (selector.match(/[.#][\w-]+/g) ?? []).some((name) => names.has(name.slice(1)) || /^\.zodo-(?:mobile|menu|coming|link)/.test(name));
  return cssBlocks(css.replace(/\/\*[\s\S]*?\*\//g, "")).map(([head, body]) => {
    if (/^@(?:media|supports)/.test(head)) { const inner = frameCss(body, names); return inner && `${head}{${inner}}`; }
    if (head === ":root") return `${head}{${body}}`;
    if (head.startsWith("@keyframes") && /hero/.test(head)) return `${head}{${body}}`;
    if (head.startsWith("@")) return "";
    const kept = selectorList(head).filter(keep);
    return kept.length ? `${kept.join(",")}{${body.trim()}}` : "";
  }).filter(Boolean).join("\n");
};
// The header, the home hero and the footer are the live ones, down to the font.
const FRAME = ".navbar-container,.section-hero,.section-footer,.zodo-mobile-menu";
const FRAME_RESET = `:where(${FRAME}),:where(${FRAME}) :where(*){box-sizing:border-box;margin:0;padding:0}:where(${FRAME}){font:400 16px/normal Effra,sans-serif;color:#1f2937}:where(${FRAME}) :where(a){text-decoration:none;color:inherit}:where(${FRAME}) :where(button){cursor:pointer;border:none;font-family:inherit}:where(${FRAME}) :where(img){display:block;max-width:100%}\n.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\n`;

const document = ({ route, title, desc, body, trail, article, scripts = "" }, { version, header, footer, runtime }) => {
  const url = SITE + (route === "/" ? "/" : `${route}/`);
  return `<!doctype html>
<html lang="en-CA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><meta name="description" content="${escape(desc)}">
<link rel="canonical" href="${url}"><link rel="icon" type="image/png" href="/zodo-site/favicon.png">
<meta property="og:type" content="${article ? "article" : "website"}"><meta property="og:site_name" content="ZODO Sales"><meta property="og:locale" content="en_CA"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(desc)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}${ASSETS}/share.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="ZODO Sales, with the sales pipeline on screen"><meta name="twitter:card" content="summary_large_image">
${fonts}<link rel="stylesheet" href="${ASSETS}/launch.css?v=${version}">${noScript}
${structuredData({ route, title, body, trail, article })}
</head><body class="${route === "/" ? "home a-blue" : COLOURS[route.replace("/features/", "")] ?? "a-blue"}"><a class="skip" href="#main">Skip to content</a>
${route === "/" ? header : header.replace(`href="${route}"`, `href="${route}" class="active-nav" aria-current="page"`)}
<main id="main">${body}</main>
${footer}
<script src="${ASSETS}/site.js?v=${version}"></script>${runtime}${scripts}</body></html>`;
};

// The forms come from the older pages word for word, so the booking script finds everything it needs.
const withoutIcons = (html) => html.replace(/<i\b[^>]*><\/i>/g, "").replace(/\sstyle="[^"]*"/g, "");
const between = (html, start, end, label) => {
  const from = html.indexOf(start), to = html.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`Could not find the ${label}`);
  return html.slice(from, to + end.length);
};
const bookDemo = (html) => {
  const form = withoutIcons(between(html, '<aside class="bd-form-card', "</aside>", "demo form"))
    .replace(/<aside[^>]*>/, '<div class="panel" role="group" aria-labelledby="book-demo-title">').replace("</aside>", '<noscript><p>Choosing a time needs JavaScript. Please write to <a href="mailto:support@zodo.ca">support@zodo.ca</a> and we’ll set it up with you.</p></noscript></div>')
    .replace('<input type="tel" name="phone"', '<input type="tel" name="phone" aria-label="Phone number, optional"').replace(/(class="bd-int-card[^"]*")([^>]*aria-checked="(true|false)")/g, '$1 aria-pressed="$3"$2')
    .replaceAll('class="bd-grid bd-grid-2"', 'class="row"').replace(/<span class="bd-int-icon[^>]*>[\s\S]*?<\/span>/g, "").replace('href="/product"', 'href="/features"');
  return `<section class="hero ask"><div class="wrap"><div class="say"><span class="label">Get demo</span><h1>See ZODO with <em>your own work in it</em></h1><p class="lead">Thirty minutes, online, with someone who knows the product. Bring your real questions.</p><ol><li>Tell us how your team sells.</li><li>Choose a time that suits you.</li><li>We show you the same week in ZODO.</li></ol></div>${form}</div></section>`;
};
const contact = `<section class="hero ask"><div class="wrap"><div class="say"><span class="label">Contact</span><h1>Ask us <em>anything</em></h1><p class="lead">Tell us which one fits, and the right person answers. Curious who we are? <a href="/about">Read about us</a>.</p><div class="doors needs-js"><button type="button" data-topic="sales" aria-pressed="false"><strong>I want to buy</strong><span>Questions about plans, features or moving your team over.</span></button><button type="button" data-topic="support" aria-pressed="false"><strong>I need help</strong><span>Something in your account isn’t working. You can also open a ticket inside ZODO, under Help Center.</span></button></div><p>You can also write to <a href="mailto:support@zodo.ca">support@zodo.ca</a>.</p></div>
<div class="panel"><form class="cp-form"><div class="row"><label>First name<input name="firstName" autocomplete="given-name" required></label><label>Last name<input name="lastName" autocomplete="family-name" required></label><label>Work email<input type="email" name="email" autocomplete="email" required></label><label><span>Phone <small>(optional)</small></span><input type="tel" name="phone" autocomplete="tel"></label></div>
<label><span>Company <small>(optional)</small></span><input name="company" autocomplete="organization"></label>
<label>What is it about?<select name="topic" required><option value="">Choose one</option><option value="sales">Buying ZODO</option><option value="support">Help with my account</option><option value="partnership">Partnership</option><option value="other">Something else</option></select></label>
<label>Your message<textarea name="message" rows="5" maxlength="500" required></textarea></label>
<label class="bd-consent-row"><input type="checkbox" name="consent" required><span>I agree that ZODO may use these details to answer me. See the <a href="/privacy-policy">Privacy policy</a>.</span></label>
<button class="bd-btn-primary" type="submit">Send message</button></form><noscript><p>This form needs JavaScript. Please write to <a href="mailto:support@zodo.ca">support@zodo.ca</a>.</p></noscript></div></div></section>`;

const takeBlock = (html, start, tag) => {
  const from = html.search(start);
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi"); tags.lastIndex = from;
  let depth = 0;
  for (let match = tags.exec(html); from >= 0 && match; match = tags.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (!depth) return html.slice(from, tags.lastIndex);
  }
  throw new Error(`Could not find the site's shared <${tag}>`);
};

export async function buildLaunchSite({ outputDir, writeRedirect, runtimeVersion }) {
  const read = (name) => readFile(path.join(here, name), "utf8");
  const shared = await readFile(path.join(outputDir, "pricing/index.html"), "utf8");
  const header = relink(takeBlock(shared, /<div\b[^>]*class="[^"]*\bnavbar-container\b/, "div")).replace(/ class="active-nav"/g, "").replace(/<img(?=[^>]*unsplash)(?![^>]*loading=)/g, '<img loading="lazy"');
  const footer = relink(takeBlock(shared, /<section\b[^>]*class="[^"]*\bsection-footer\b/, "section"));
  const homeHero = takeBlock(await readFile(path.join(outputDir, "index.html"), "utf8"), /<section\b[^>]*class="[^"]*\bsection-hero\b/, "section");
  const names = new Set([...(header + footer + homeHero).matchAll(/class="([^"]+)"/g)].flatMap((match) => match[1].split(/\s+/)).filter((name) => !["active", "dot"].includes(name)).concat("industriesMegaMenu", "industries-open", "active-nav", "nav-login"));
  // The same order as on the live home page.
  const siteCss = async (name) => frameCss(await readFile(path.join(outputDir, "assets", name), "utf8"), names);
  const frame = [FRAME_RESET, await siteCss("styles.css"), await read("frame.css"), await siteCss("responsive-overrides.css"), await siteCss("sales-automation.css")].join("\n");
  const css = `${await read("theme.css")}\n${frame}`, js = await read("site.js");
  const version = createHash("sha256").update(css).update(js).digest("hex").slice(0, 12);
  const assets = path.join(outputDir, "assets/launch");
  await mkdir(assets, { recursive: true });
  await writeFile(path.join(assets, "launch.css"), css);
  await writeFile(path.join(assets, "site.js"), js);
  await cp(path.join(here, "img"), assets, { recursive: true });
  const write = async (route, html) => {
    const file = path.join(outputDir, route === "/" ? "index.html" : `${route.slice(1)}/index.html`);
    await mkdir(path.dirname(file), { recursive: true });
    // The same address form as the canonical links and the sitemap.
    await writeFile(file, html.replace(/href="(\/(?:(?:features|blog|tutorials)(?:\/[a-z-]+)?|product|whats-new|about|pricing|book-demo|contact|security|privacy-policy|terms-of-service))"/g, 'href="$1/"'));
  };

  const page = { version, header, footer, runtime: "" };
  const runtime = `<script defer src="/zodo-site/assets/site-runtime.js?v=${runtimeVersion}"></script>`;
  const oldDemo = await readFile(path.join(outputDir, "book-demo/index.html"), "utf8");
  const forms = [
    { route: "/book-demo", title: "Book a demo | ZODO Sales", desc: "Book a free 30-minute online demo of ZODO Sales. Tell us how your team works, choose a time and bring your questions.", body: bookDemo(oldDemo), scripts: '<script defer src="/zodo-site/assets/js/script.js"></script>' },
    { route: "/contact", title: "Contact us | ZODO Sales", desc: "Ask about ZODO Sales, get help with your account or talk about a partnership. Send a message or write to support@zodo.ca.", body: contact },
  ];
  page.runtime = runtime;
  for (const item of [...pages, ...forms]) await write(item.route, document(item.route === "/" ? { ...item, body: tuneHero(homeHero) + item.body } : item, page));

  for (const route of keptPages) {
    const file = path.join(outputDir, route.slice(1), "index.html");
    await writeFile(file, relink(await readFile(file, "utf8")));
  }
  for (const [from, to] of movedPages) await writeRedirect(`${from.slice(1)}/index.html`, to, "ZODO Sales");
  await writeRedirect("product.html", "/product", "ZODO Sales");

  await writeFile(path.join(outputDir, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${launchPages.map((route) => `  <url><loc>${SITE}${route === "/" ? "/" : `${route}/`}</loc><lastmod>${LASTMOD}</lastmod></url>`).join("\n")}\n</urlset>\n`);
  await writeFile(path.join(outputDir, "404.html"), document({ route: "/404", title: "Page not found | ZODO Sales", desc: "This page isn’t here.", body: '<section class="lost"><div class="wrap"><h1>This page isn’t here</h1><p class="lead">It may have moved, or the address may have a typo.</p><p><a class="btn" href="/features">See the features</a></p></div></section>' }, page).replace(/<link rel="canonical"[^>]*>/, '<meta name="robots" content="noindex">').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ""));
  return (await readdir(assets)).length;
}
