// Builds the Sales launch site on top of the older public pages.
// build.mjs calls this last, so these pages replace the older versions of the same addresses.
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pages, FEATURE_NAMES } from "./pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = "https://sales.zodo.ca";
const ASSETS = "/zodo-site/assets/launch";
const LASTMOD = "2026-12-26";
const fonts = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&family=Gabarito:wght@500;600;700&display=swap">';

// Older addresses that people and search engines may still have.
export const movedPages = new Map([
  ["/product", "/features"],
  ["/solutions", "/features"],
  ["/demo", "/book-demo"],
  ["/product/job-management", "/features/deals"],
  ["/product/customer-crm", "/features/leads"],
  ["/product/proposals", "/features/proposals"],
  ["/product/invoicing", "/features/invoices"],
  ["/product/mobile-app", "/features"],
]);
export const launchPages = [...pages.map((page) => page.route), "/book-demo", "/contact"];
// These keep their text and get the new header and footer.
const keptPages = ["/whats-new", "/about", "/blog", "/privacy-policy", "/terms-of-service"];

const NAV = [["/features", "Features"], ["/features/automation", "Automation"], ["/features/ai-sales-rep", "AI Sales Rep"], ["/features/whatsapp-sms-calls", "WhatsApp and calls"], ["/pricing", "Pricing"], ["/login", "Log in"]];
const brand = `<a class="zs-brand" href="/"><img src="${ASSETS}/logo.svg" alt="" width="36" height="36">ZODO Sales</a>`;
const header = (route) => `<header class="zs-top"><div class="in">${brand}
<button class="menu" type="button" aria-expanded="false" aria-controls="zs-nav">Menu</button>
<nav id="zs-nav" aria-label="Main">${NAV.map(([href, label]) => `<a href="${href}"${href === route ? ' aria-current="page"' : ""}>${label}</a>`).join("")}<a class="zs-demo" href="/book-demo">Book a demo</a></nav></div></header>`;
const footer = `<footer class="zs-foot"><div class="in">
<div>${brand}<p>Sales CRM for small and mid-sized businesses. Made in Canada by YourSoft Digital.</p></div>
<div class="links"><h2>Features</h2>${[...FEATURE_NAMES].map(([href, name]) => `<a href="${href}">${name}</a>`).join("")}</div>
<div class="links"><h2>ZODO</h2><a href="https://www.zodo.ca">ZODO company</a><a href="https://roofing.zodo.ca">Roofing CRM</a><a href="https://salon.zodo.ca">Salon CRM</a><a href="https://www.zodo.ca/about/">About us</a><a href="https://www.zodo.ca/blog/">Blog</a></div>
<div class="links"><h2>Your account</h2><a href="/signup">Start free</a><a href="/login">Log in</a><a href="/pricing">Pricing</a><a href="/contact">Contact</a><a href="mailto:support@zodo.ca">support@zodo.ca</a></div>
<p class="legal">© 2026 ZODO. Product pictures are real screens filled with made-up customers. <a href="/privacy-policy">Privacy policy</a> <a href="/terms-of-service">Terms of service</a></p>
</div></footer>`;

const escape = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const strip = (html) => html.replace(/<[^>]+>/g, "").trim();
const structuredData = ({ route, title, body }) => {
  const graph = [];
  if (route === "/") {
    graph.push({ "@type": "Organization", "@id": "https://www.zodo.ca/#organization", name: "ZODO", url: "https://www.zodo.ca/", logo: `${SITE}${ASSETS}/logo.svg`, email: "support@zodo.ca" });
    graph.push({ "@type": "WebSite", name: "ZODO Sales", url: `${SITE}/`, publisher: { "@id": "https://www.zodo.ca/#organization" } });
    graph.push({ "@type": "SoftwareApplication", name: "ZODO Sales CRM", applicationCategory: "BusinessApplication", operatingSystem: "Web browser", url: `${SITE}/`, publisher: { "@id": "https://www.zodo.ca/#organization" } });
  } else {
    const trail = [["ZODO Sales", "/"], ...(FEATURE_NAMES.has(route) ? [["Features", "/features"], [FEATURE_NAMES.get(route), route]] : [[title.split(" | ")[0], route]])];
    graph.push({ "@type": "BreadcrumbList", itemListElement: trail.map(([name, href], index) => ({ "@type": "ListItem", position: index + 1, name, item: SITE + (href === "/" ? "/" : `${href}/`) })) });
  }
  const questions = [...body.matchAll(/<summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p>/g)];
  if (questions.length) graph.push({ "@type": "FAQPage", mainEntity: questions.map(([, q, a]) => ({ "@type": "Question", name: strip(q), acceptedAnswer: { "@type": "Answer", text: strip(a) } })) });
  return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c")}</script>`;
};

const noScript = "<noscript><style>.zs-top nav{display:flex!important;position:static!important;flex-flow:row wrap!important}.zs-top .in{height:auto!important;flex-wrap:wrap}.zs-top .menu,.steps,.next,.again,.tabs,.needs-js,.says,.times,.rail,.panel form,.switch,.pick,.ride{display:none!important}.flow[hidden],.chat[hidden],.made-list[hidden],.answer[hidden]{display:grid!important;margin-top:20px}</style></noscript>";
const document = ({ route, title, desc, body, scripts = "" }, version) => {
  const url = SITE + (route === "/" ? "/" : `${route}/`);
  return `<!doctype html>
<html lang="en-CA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><meta name="description" content="${escape(desc)}">
<link rel="canonical" href="${url}"><link rel="icon" type="image/png" href="/zodo-site/favicon.png">
<meta property="og:type" content="website"><meta property="og:site_name" content="ZODO Sales"><meta property="og:locale" content="en_CA"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(desc)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}${ASSETS}/share.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="ZODO Sales, with the sales pipeline on screen"><meta name="twitter:card" content="summary_large_image">
${fonts}<link rel="stylesheet" href="${ASSETS}/launch.css?v=${version}">${noScript}
${structuredData({ route, title, body })}
</head><body><a class="skip" href="#main">Skip to content</a>
${header(route)}
<main id="main">${body}</main>
${footer}<script src="${ASSETS}/site.js?v=${version}"></script>${scripts}</body></html>`;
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
    .replace(/<aside[^>]*>/, '<div class="panel" role="group" aria-labelledby="book-demo-title">').replace("</aside>", "</div>")
    .replace('<input type="tel" name="phone"', '<input type="tel" name="phone" aria-label="Phone number, optional"').replace(/(class="bd-int-card[^"]*")([^>]*aria-checked="(true|false)")/g, '$1 aria-pressed="$3"$2')
    .replaceAll('class="bd-grid bd-grid-2"', 'class="row"').replace(/<span class="bd-int-icon[^>]*>[\s\S]*?<\/span>/g, "").replace('href="/product"', 'href="/features"');
  return `<section class="hero ask"><div class="wrap"><div class="say"><h1>See ZODO with your own work in it</h1><p class="lead">Thirty minutes, online, with someone who knows the product. Bring your real questions.</p><ol><li>Tell us how your team sells.</li><li>Choose a time that suits you.</li><li>We show you the same week in ZODO.</li></ol></div>${form}</div></section>`;
};
const contact = `<section class="hero ask"><div class="wrap"><div class="say"><h1>Ask us anything</h1><p class="lead">Questions about ZODO, help with your account, or an idea you’d like to talk about.</p><p>You can also write to <a href="mailto:support@zodo.ca">support@zodo.ca</a>.</p></div>
<div class="panel"><form class="cp-form"><div class="row"><label>First name<input name="firstName" autocomplete="given-name" required></label><label>Last name<input name="lastName" autocomplete="family-name" required></label><label>Work email<input type="email" name="email" autocomplete="email" required></label><label><span>Phone <small>(optional)</small></span><input type="tel" name="phone" autocomplete="tel"></label></div>
<label><span>Company <small>(optional)</small></span><input name="company" autocomplete="organization"></label>
<label>What is it about?<select name="topic" required><option value="">Choose one</option><option value="sales">Buying ZODO</option><option value="support">Help with my account</option><option value="partnership">Partnership</option><option value="other">Something else</option></select></label>
<label>Your message<textarea name="message" rows="5" maxlength="500" required></textarea></label>
<label class="bd-consent-row"><input type="checkbox" name="consent" required><span>I agree that ZODO may use these details to answer me. See the <a href="/privacy-policy">Privacy policy</a>.</span></label>
<button class="bd-btn-primary" type="submit">Send message</button></form><noscript><p>This form needs JavaScript. Please write to <a href="mailto:support@zodo.ca">support@zodo.ca</a>.</p></noscript></div></div></section>`;

const cutBlock = (html, start, tag) => {
  const from = html.search(start);
  if (from < 0) return html;
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi"); tags.lastIndex = from;
  let depth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (!depth) return html.slice(0, from) + html.slice(tags.lastIndex);
  }
  throw new Error(`Unclosed <${tag}> in an older page`);
};

export async function buildLaunchSite({ outputDir, writeRedirect, runtimeVersion }) {
  const read = (name) => readFile(path.join(here, name), "utf8");
  const chrome = await read("chrome.css");
  const css = [await read("base.css"), chrome, await read("sales.css")].join("\n"), js = await read("site.js");
  const version = createHash("sha256").update(css).update(js).digest("hex").slice(0, 12);
  const assets = path.join(outputDir, "assets/launch");
  await mkdir(assets, { recursive: true });
  await writeFile(path.join(assets, "launch.css"), css);
  await writeFile(path.join(assets, "chrome.css"), chrome);
  await writeFile(path.join(assets, "site.js"), js);
  await cp(path.join(here, "img"), assets, { recursive: true });
  const write = async (route, html) => {
    const file = path.join(outputDir, route === "/" ? "index.html" : `${route.slice(1)}/index.html`);
    await mkdir(path.dirname(file), { recursive: true });
    // The same address form as the canonical links and the sitemap.
    await writeFile(file, html.replace(/href="(\/(?:features(?:\/[a-z-]+)?|pricing|book-demo|contact|privacy-policy|terms-of-service))"/g, 'href="$1/"'));
  };

  const runtime = `<script defer src="/zodo-site/assets/site-runtime.js?v=${runtimeVersion}"></script>`;
  const oldDemo = await readFile(path.join(outputDir, "book-demo/index.html"), "utf8");
  const forms = [
    { route: "/book-demo", title: "Book a demo | ZODO Sales", desc: "Book a free 30-minute online demo of ZODO Sales. Tell us how your team works, choose a time and bring your questions.", body: bookDemo(oldDemo), scripts: `<script defer src="/zodo-site/assets/js/script.js"></script>${runtime}` },
    { route: "/contact", title: "Contact us | ZODO Sales", desc: "Ask about ZODO Sales, get help with your account or talk about a partnership. Send a message or write to support@zodo.ca.", body: contact, scripts: runtime },
  ];
  for (const page of [...pages, ...forms]) await write(page.route, document(page, version));

  for (const route of keptPages) {
    const file = path.join(outputDir, route.slice(1), "index.html");
    let html = await readFile(file, "utf8");
    html = cutBlock(html, /<div\b[^>]*class="[^"]*\bnavbar-container\b/, "div");
    html = cutBlock(html, /<section\b[^>]*class="[^"]*\bsection-footer\b/, "section");
    html = html.replace("</head>", `${fonts}<link rel="stylesheet" href="${ASSETS}/chrome.css?v=${version}">\n</head>`)
      .replace(/<body\b[^>]*>/, (body) => `${body}\n${header(route)}`)
      .replace("</body>", `${footer}<script src="${ASSETS}/site.js?v=${version}"></script>\n</body>`);
    await writeFile(file, html);
  }
  for (const [from, to] of movedPages) await writeRedirect(`${from.slice(1)}/index.html`, to, "ZODO Sales");
  await writeRedirect("product.html", "/features", "ZODO Sales");

  await writeFile(path.join(outputDir, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${launchPages.map((route) => `  <url><loc>${SITE}${route === "/" ? "/" : `${route}/`}</loc><lastmod>${LASTMOD}</lastmod></url>`).join("\n")}\n</urlset>\n`);
  await writeFile(path.join(outputDir, "404.html"), document({ route: "/404", title: "Page not found | ZODO Sales", desc: "This page isn’t here.", body: '<section class="lost"><div class="wrap"><h1>This page isn’t here</h1><p class="lead">It may have moved, or the address may have a typo.</p><p><a class="btn" href="/features">See the features</a></p></div></section>' }, version).replace(/<link rel="canonical"[^>]*>/, '<meta name="robots" content="noindex">').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ""));
  return (await readdir(assets)).length;
}
