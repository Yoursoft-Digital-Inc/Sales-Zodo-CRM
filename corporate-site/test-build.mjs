import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicRoutes, publicFileForPath } from "./public-routes.mjs";
import { launchPages as englishPages, frenchPages, movedPages } from "./launch/build-launch.mjs";

const launchPages = [...englishPages, ...frenchPages];

const siteDir = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(siteDir, "dist");
const expectedRoutes = [
  "index.html",
  "product/index.html",
  "features/index.html",
  "whats-new/index.html",
  "contact/index.html",
  "about/index.html",
  "blog/index.html",
  "tutorials/index.html",
  "pricing/index.html",
  "book-demo/index.html",
  "privacy-policy/index.html",
  "terms-of-service/index.html",
  "about-us/index.html",
  "contact-us/index.html",
  "product.html",
  "pricing.html",
  "book-demo.html",
  "404.html",
  "favicon.ico",
  "favicon.png",
  "robots.txt",
  "sitemap.xml",
];
const primaryPageRoutes = [
  "index.html",
  "product/index.html",
  "features/index.html",
  "whats-new/index.html",
  "contact/index.html",
  "about/index.html",
  "blog/index.html",
  "tutorials/index.html",
  "pricing/index.html",
  "book-demo/index.html",
  "privacy-policy/index.html",
  "terms-of-service/index.html",
];

for (const route of expectedRoutes) await access(path.join(dist, route));
await assert.rejects(access(path.join(dist, "blog/roofing-crm/index.html")));
assert.equal(publicRoutes.has("/blog/roofing-crm"), false);
assert.equal(publicRoutes.has("/blog/roofing-crm/"), false);
for (const route of ["privacy-policy", "terms-of-service"]) {
  const html = await readFile(path.join(dist, route, "index.html"), "utf8");
  assert.match(html, new RegExp(`<link rel="canonical" href="https://www\\.zodo\\.ca/${route}/">`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://sales\\.zodo\\.ca/${route}/">`));
}
for (const route of launchPages.filter((page) => page !== "/").map((page) => page.slice(1))) {
  const html = await readFile(path.join(dist, route, "index.html"), "utf8");
  assert.match(html, new RegExp(`<link rel="canonical" href="https://sales\\.zodo\\.ca/${route}/">`));
}
const sitemap = await readFile(path.join(dist, "sitemap.xml"), "utf8");
assert.deepEqual([...sitemap.matchAll(/<loc>https:\/\/sales\.zodo\.ca(\/[^<]*)<\/loc>/g)].map((match) => match[1]), launchPages.map((page) => page === "/" ? "/" : `${page}/`));
// Every older product address, including the ones the CRM app used to answer, leads to a page that exists.
const featureSource = await readFile(path.join(siteDir, "../frontend/src/data/salesProductFeatureContent.ts"), "utf8");
for (const [, slug] of featureSource.matchAll(/^    slug: "([^"]+)"/gm)) assert.ok(movedPages.has(`/product/${slug}`), `/product/${slug} has no redirect`);
for (const [from, to] of movedPages) {
  assert.match(await readFile(path.join(dist, publicFileForPath(from)), "utf8"), new RegExp(`http-equiv="refresh" content="0;url=${to}"`));
  await access(path.join(dist, publicFileForPath(to)));
}
assert.doesNotMatch(sitemap, /sales\.zodo\.ca\/(?:privacy-policy|terms-of-service)\//);

const favicon = await readFile(path.join(dist, "favicon.ico"));
assert.equal(favicon.readUInt16LE(0), 0);
assert.equal(favicon.readUInt16LE(2), 1);
assert.equal(favicon.readUInt16LE(4), 1);

const htmlFiles = [];
const walk = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const item = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(item);
    else if (entry.name.endsWith(".html")) htmlFiles.push(item);
  }
};
await walk(dist);

for (const file of htmlFiles) {
  const html = await readFile(file, "utf8");
  assert.doesNotMatch(html, /(?:href|src)=["'][^"']*pages\/[^"']+\.html/i, `${file} contains a reference-page URL`);
  assert.doesNotMatch(html, /javascript:/i, `${file} contains a javascript URL`);
  assert.doesNotMatch(html, /<div\s+class=["']hamburger["']/i, `${file} contains an inaccessible menu toggle`);
  assert.match(html, /<meta\s+name=["']viewport["']/i, `${file} is missing viewport metadata`);

  for (const match of html.matchAll(/\b(?:href|src|poster)=["'](\/zodo-site\/assets\/[^"'?#]+)[^"']*["']/gi)) {
    const assetPath = decodeURIComponent(match[1].replace(/^\/zodo-site\/assets\//, ""));
    await access(path.join(dist, "assets", assetPath));
  }
}

const launchHtml = new Map();
for (const page of launchPages) launchHtml.set(page, await readFile(path.join(dist, publicFileForPath(page)), "utf8"));
const appLinks = new Set(["/login", "/signup"]);
const kept = ["/privacy-policy", "/terms-of-service"];
for (const page of [...launchPages, ...kept]) {
  const html = launchHtml.get(page) ?? await readFile(path.join(dist, publicFileForPath(page)), "utf8");
  assert.equal((html.match(/class="navbar-container"/g) || []).length, 1, `${page} needs the site's header, once`);
  assert.equal((html.match(/class="section-footer"/g) || []).length, 1, `${page} needs the site's footer, once`);
  assert.doesNotMatch(html, /href="\/solutions\/?"/, `${page} links to an address that has moved`);
}
for (const [page, html] of launchHtml) {
  assert.equal((html.match(/<h1\b/g) || []).length, 1, `${page} needs one main heading`);
  assert.match(html, new RegExp(`<html lang="${page.startsWith("/fr") ? "fr" : "en"}-CA">`), `${page} names the wrong language`);
  assert.doesNotMatch(html, /coming soon/i, `${page} says coming soon`);
  assert.doesNotMatch(html, /quickbooks|\bslack\b|\bsso\b|google calendar|outlook|two-factor/i, `${page} claims a feature that isn't planned`);
  assert.doesNotMatch(html, /\{\{|undefined|\bNaN\b/, `${page} has an unfinished piece of text`);
  const title = html.match(/<title>([^<]+)</)[1], description = html.match(/name="description" content="([^"]+)"/)[1];
  assert.ok(title.length <= 62, `${page} title is ${title.length} characters`);
  assert.ok(description.length >= 70 && description.length <= 160, `${page} description is ${description.length} characters`);
  JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  for (const [, href] of html.matchAll(/<a\b[^>]*href="(\/[^"#?]*)/g)) {
    if (!appLinks.has(href)) await access(path.join(dist, publicFileForPath(href) ?? `missing link ${href}`));
  }
  for (const [button] of html.matchAll(/<button\b[^>]*data-show="[^"]+"/g)) {
    const id = button.match(/data-show="([^"]+)"/)[1];
    assert.ok(html.includes(`data-flow="${id}"`), `${page} has a button with nothing to show: ${id}`);
  }
  for (const [image] of html.matchAll(/<img\b[^>]*>/g)) assert.match(image, /\balt="/, `${page} has a picture without alt text`);
}
assert.equal(new Set([...launchHtml.values()].map((html) => html.match(/<title>([^<]+)</)[1])).size, launchPages.length, "Every page needs its own title");

const primaryPagesHtml = (
  await Promise.all(primaryPageRoutes.map((route) => readFile(path.join(dist, route), "utf8")))
).join("\n");
const visiblePublicCopy = primaryPagesHtml
  .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
  .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/\s+/g, " ");
assert.doesNotMatch(
  visiblePublicCopy,
  /\broof(?:ing|ers?)?\b|\binspection(?:s)?\b|\binsurance claim(?:s)?\b|\bjob[- ]site(?:s)?\b/i,
  "Sales CRM public pages contain industry-specific marketing copy",
);
const unsupportedProof = [
  /Trusted by mid-sized businesses/i,
  /Trusted by businesses across industries/i,
  /Trusted by roofing companies/i,
  /NORTHSTAR(?:\s|<)[\s\S]{0,80}ROOFING/i,
  /PEAK(?:\s|<)[\s\S]{0,80}CONSTRUCTION/i,
  /SUMMIT(?:\s|<)[\s\S]{0,80}CONTRACTING/i,
  /BRIGHTLINE(?:\s|<)[\s\S]{0,80}SOLUTIONS/i,
  /CLEARVIEW(?:\s|<)[\s\S]{0,80}EXTERIORS/i,
  /NORTHERN PEAK/i,
  /Happy Clients/i,
  /Projects Delivered/i,
  /Countries Served/i,
  /Client Rating/i,
  /Save 8\+ hours per job/i,
  /99\.9% uptime guarantee/i,
  /Real Results from Roofing Companies/i,
];

for (const claim of unsupportedProof) {
  assert.doesNotMatch(primaryPagesHtml, claim, `Generated pages contain unsupported proof: ${claim}`);
}

const contact = launchHtml.get("/contact");
assert.match(contact, /class="cp-form"/);
for (const name of ["firstName", "lastName", "email", "phone", "company", "topic", "message", "consent"]) assert.match(contact, new RegExp(`name="${name}"`));
for (const price of ["$149", "$249", "$399", "$1,609", "$2,689", "$4,309"]) assert.ok(launchHtml.get("/pricing").includes(price), `Pricing lost ${price}`);

const bookDemo = await readFile(path.join(dist, "book-demo/index.html"), "utf8");
assert.match(bookDemo, /Tell us about your team/i);
assert.match(bookDemo, /name="contactConsent" required/i);
assert.match(bookDemo, /name="marketingConsent"/i);
if (process.env.ZODO_WHATSAPP_ENABLED === "true") {
  assert.match(bookDemo, /name="whatsappConsent"/i);
} else {
  assert.doesNotMatch(bookDemo, /name="whatsappConsent"/i);
}
assert.match(bookDemo, /data-value="sales"/i);
assert.match(bookDemo, /data-value="sales"[^>]*aria-checked="true"/i);
assert.match(bookDemo, /data-value="recruiter"/i);
assert.match(bookDemo, /id="demoScheduleStep"/i);
assert.match(bookDemo, /id="demoConfirmedStep"/i);

const runtime = await readFile(path.join(dist, "assets/site-runtime.js"), "utf8");
assert.match(runtime, /src="\/zodo-site\/assets\/zodofavicon512by512\.svg"/);
assert.match(runtime, /API_ORIGIN = "https:\/\/salesapi\.zodo\.ca"/);
assert.doesNotMatch(runtime, /roofing\.zodo\.ca|Roofing CRM|\"roofing\"/i);
assert.match(runtime, /\/api\/v1\/public\/contact/);
assert.match(runtime, /\/api\/v1\/public\/demo-requests/);
assert.match(runtime, /CRM_ORIGIN = "https:\/\/sales\.zodo\.ca"/);
assert.match(runtime, /CRM_ORIGIN}\/forgot-password/);
assert.match(runtime, /data-mobile-industry-search-input/);
assert.match(runtime, /data-mobile-industry-card/);
assert.match(runtime, /window\.matchMedia\("\(min-width: 769px\)"\)/);

console.log(`Verified ${htmlFiles.length} generated HTML files and ${expectedRoutes.length} required outputs.`);
