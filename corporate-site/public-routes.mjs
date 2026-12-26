// This file has no imports: the publish step copies it to the server on its own.

// Only marketing routes belong here; CRM, authentication and customer links stay in the SPA.
export const publicRoutes = new Map([
  ["/", "index.html"],
  ...["product", "whats-new", "contact", "about", "blog", "pricing", "book-demo", "privacy-policy", "terms-of-service", "about-us", "contact-us", "features", "solutions", "demo", "security", "tutorials"].flatMap((route) => [
    [`/${route}`, `${route}/index.html`],
    [`/${route}/`, `${route}/index.html`],
  ]),
  ...["about-us", "contact-us", "product", "pricing", "book-demo", "sign-in"].map((route) => [`/${route}.html`, `${route}.html`]),
  // Launch site feature pages, and the older product addresses that now lead to them.
  ...["automation", "ai-sales-rep", "whatsapp-sms-calls", "leads", "deals", "meeting-booking", "proposals", "invoices"].map((slug) => `features/${slug}`)
    .concat(["job-management", "customer-crm", "proposals", "invoicing", "mobile-app"].map((slug) => `product/${slug}`)).flatMap((route) => [
      [`/${route}`, `${route}/index.html`],
      [`/${route}/`, `${route}/index.html`],
    ]),
  // Articles, tutorials and French pages. test-routing.mjs checks these against the pages themselves.
  ...[
    "blog/how-fast-to-answer-a-new-lead", "blog/sales-follow-up-schedule", "blog/whatsapp-for-sales-canada-consent", "blog/spreadsheet-to-crm", "blog/what-an-ai-sales-agent-should-do",
    "tutorials/import-leads", "tutorials/lead-form-on-your-website", "tutorials/set-up-your-pipeline", "tutorials/connect-your-mailbox", "tutorials/ai-sales-rep-with-approval", "tutorials/publish-your-booking-page", "tutorials/send-a-proposal-for-signature", "tutorials/send-an-invoice-and-record-a-payment",
    "fr", "fr/product", "fr/features", "fr/features/automation", "fr/features/ai-sales-rep", "fr/features/whatsapp-sms-calls", "fr/features/leads", "fr/features/deals", "fr/features/meeting-booking", "fr/features/proposals", "fr/features/invoices", "fr/pricing", "fr/security", "fr/about", "fr/book-demo", "fr/contact",
  ].flatMap((route) => [
    [`/${route}`, `${route}/index.html`],
    [`/${route}/`, `${route}/index.html`],
  ]),
  ["/robots.txt", "robots.txt"],
  ["/sitemap.xml", "sitemap.xml"],
  ["/zodo-site/favicon.png", "favicon.png"],
  ["/zodo-site/favicon.ico", "favicon.ico"],
]);

// Moved addresses answer with a permanent redirect. The pages built for them are only a fallback.
export const publicRedirects = new Map([
  ["/product.html", "/product/"], ["/solutions", "/features/"],
  ["/product/job-management", "/features/deals/"], ["/product/customer-crm", "/features/leads/"],
  ["/product/proposals", "/features/proposals/"], ["/product/invoicing", "/features/invoices/"],
  ["/product/mobile-app", "/product/"], ["/demo", "/book-demo/"],
  ["/about-us", "/about/"], ["/about-us.html", "/about/"], ["/contact-us", "/contact/"], ["/contact-us.html", "/contact/"],
  ["/pricing.html", "/pricing/"], ["/book-demo.html", "/book-demo/"], ["/sign-in.html", "/login"],
]);

export function publicFileForPath(pathname) {
  if (publicRoutes.has(pathname)) return publicRoutes.get(pathname);
  if (!pathname.startsWith("/zodo-site/assets/")) return null;
  try {
    const relative = decodeURIComponent(pathname.slice("/zodo-site/".length));
    if (relative.split("/").some((segment) => segment === "..") || relative.includes("\\") || relative.includes("\0")) return null;
    return relative;
  } catch {
    return null;
  }
}
