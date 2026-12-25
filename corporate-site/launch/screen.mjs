// A real CRM screen that plays: its parts load, then something happens on it.
// screens.json holds, for each picture, where its parts are (in the 1440 x 900 space of the capture)
// and what happens: a card moves (fly), a value changes (pop), a button is pressed (point), steps light up (trace).
// "after" pictures are the same CRM screen, captured again once the change was made.
import { readFileSync } from "node:fs";

const SCREENS = JSON.parse(readFileSync(new URL("./screens.json", import.meta.url), "utf8"));
const W = 1440, H = 900, pct = (n) => `${+(n * 100).toFixed(3)}%`;
const box = ([x, y, w, h]) => `left:${pct(x / W)};top:${pct(y / H)};width:${pct(w / W)};height:${pct(h / H)}`;
const crop = ([x, y, w, h], from) => `background-image:var(--${from});background-size:${pct(W / w)} ${pct(H / h)};background-position:${pct(w === W ? 0 : x / (W - w))} ${pct(h === H ? 0 : y / (H - h))}`;
const sec = (n) => `${+n.toFixed(2)}s`;
const POINTER = '<svg class="cursor" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.5v17l4.6-4.3 3 6.6 3-1.4-3-6.4h6.4z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';

export const screen = (name, alt, { eager = false, className = "" } = {}) => {
  const s = SCREENS[name];
  if (!s) throw new Error(`No CRM screen called ${name}`);
  const url = (file) => `/zodo-site/assets/launch/${file}.webp`;
  const loading = eager ? ' fetchpriority="high"' : ' loading="lazy"';
  const picture = (file, extra) => `<img src="${url(file)}" width="1800" height="1125" decoding="async"${extra}>`;
  const loaded = .25 + s.pieces.length * .06 + .45, act = loaded + (s.point ? 1.15 : .25), done = act + (s.fly ? .8 : .35);
  const parts = [picture(name, ` alt="${alt}"${loading}`)];
  if (s.after) parts.push(picture(`${name}-after`, ` alt="" class="after"${eager ? ' fetchpriority="low"' : ' loading="lazy"'}`));
  s.pieces.forEach(([x, y, w, h, color], i) => parts.push(`<i class="pc" style="${box([x, y, w, h])};background:${color};--i:${i}"><b style="${crop([x, y, w, h], "a")}"></b></i>`));
  if (s.wipe) parts.push(`<i class="wipe" style="${box(s.wipe)}"></i>`);
  if (s.fly) {
    const [from, to] = s.fly;
    parts.push(`<i class="gap" style="${box(from)};${crop(from, "b")}"></i><i class="fly" style="${box(from)};${crop(from, "a")};--x:${pct((to[0] - from[0]) / from[2])};--y:${pct((to[1] - from[1]) / from[3])}"></i>`);
  }
  (s.pop ?? []).forEach((r, i) => parts.push(`<i class="pop" style="${box(r)};${crop(r, "b")};--i:${i}"></i>`));
  if (s.ring) parts.push(`<i class="ring" style="${box(s.ring)}"></i>`);
  (s.trace ?? []).forEach(([x, y], i) => parts.push(`<i class="ring" style="${box([x - s.size / 2, y - s.size / 2, s.size, s.size])};--i:${i}"></i>`));
  if (s.point) parts.push(`<span class="point" style="left:${pct(s.point[0] / W)};top:${pct(s.point[1] / H)}">${POINTER}</span>`);
  return `<div class="crm ${className}" style="--focus:${s.focus};--a:url(${url(name)});--b:url(${url(s.after ? `${name}-after` : name)});--loaded:${sec(loaded)};--act:${sec(act)};--done:${sec(done)}"><div class="view">${parts.join("")}</div></div>`;
};
