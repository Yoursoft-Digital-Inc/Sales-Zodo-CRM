/* French pages: the site's own scripts write a few English words while the page is open (the phone menu,
   form messages, the booking steps). This changes them to French. The rest of the page is built in French. */
{
const LIST = {/*LIST*/}, PAGES = [/*PAGES*/];
const clock = (h, m, half) => { const n = (+h % 12) + (half === "pm" ? 12 : 0); return `${n}\u00a0h${m === "00" ? "" : `\u00a0${m}`}`; };
const FROM = { "a CSV file": "d’un fichier CSV", "your website form": "de votre formulaire Web", "another tool": "d’un autre outil", "a phone call you typed in": "d’un appel que vous avez saisi" };
const say = (text) => LIST[text]
  ?? text.replace(/^(.+) came from (.+)\. This lead goes to (.+), who had (\d+) open\.$/, (all, who, from, mate, n) => `${who} vient ${FROM[from] ?? from}. Ce prospect va à ${mate}, qui en avait ${n}.`)
    .replace(/^(\d+):(\d\d) (am|pm)$/, (all, h, m, half) => clock(h, m, half))
    .replace(/^(.+) demo$/, "Démo : $1").replace(/^(.+) is coming soon$/, "Bientôt offert");
const change = (node) => {
  if (node.nodeType === 3) {
    const text = node.data.trim(), french = text && say(text.replace(/\s+/g, " "));
    if (french && french !== text) node.data = node.data.replace(text, () => french);
    return;
  }
  if (node.nodeType !== 1 || /^(SCRIPT|STYLE|SVG)$/i.test(node.tagName) || node.lang === "en-CA") return;
  for (const name of ["aria-label", "placeholder", "title", "alt"]) { const value = node.getAttribute(name); if (value && LIST[value]) node.setAttribute(name, LIST[value]); }
  if (node.tagName === "A") { const [, path, rest] = (node.getAttribute("href") ?? "").match(/^(\/[^?#]*?)\/?([?#].*)?$/) ?? []; if (path !== undefined && PAGES.includes(path || "/")) node.setAttribute("href", `/fr${path === "/" ? "" : path}/${rest ?? ""}`); }
  node.childNodes.forEach(change);
};
document.addEventListener("DOMContentLoaded", () => {
  change(document.body);
  new MutationObserver((list) => list.forEach((x) => (x.type === "characterData" ? change(x.target) : x.addedNodes.forEach(change)))).observe(document.body, { childList: true, characterData: true, subtree: true });
});
/* the menu's demo button opens the French booking page */
addEventListener("click", (e) => { if (e.target.closest?.(".btn-getdemo,.getfreedmobile")) { e.preventDefault(); e.stopImmediatePropagation(); location.href = "/fr/book-demo/"; } }, true);
}
