{
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const press = (list, on) => list.forEach((b) => b.setAttribute("aria-pressed", b === on));

document.documentElement.classList.add("js");

/* follow one customer: a native sideways scroller with step buttons */
$$(".story").forEach((root) => {
  const track = $(".track", root), steps = $$(".steps button", root);
  let at = 0, aim = 0; // aim: the step we are scrolling to, so quick key presses add up
  const mark = (i) => {
    at = i;
    root.style.setProperty("--at", i);
    steps.forEach((s, k) => { s.classList.toggle("done", k < i); k === i ? s.setAttribute("aria-current", "step") : s.removeAttribute("aria-current"); });
    const bar = steps[0].parentNode, s = steps[i];
    if (bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: s.offsetLeft - bar.offsetLeft - 20, behavior: calm ? "auto" : "smooth" });
  };
  const go = (i) => { aim = i = Math.max(0, Math.min(steps.length - 1, i)); track.scrollTo({ left: i * track.clientWidth, behavior: calm ? "auto" : "smooth" }); };
  steps.forEach((s, i) => s.addEventListener("click", () => go(i)));
  $$(".next", root).forEach((b, i) => b.addEventListener("click", () => { go(i + 1); track.focus({ preventScroll: true }); }));
  track.addEventListener("keydown", (e) => {
    if (e.target !== track || !["ArrowRight", "ArrowLeft"].includes(e.key)) return;
    e.preventDefault(); go(aim + (e.key === "ArrowRight" ? 1 : -1));
  });
  let wide = track.clientWidth; // turning a phone keeps the same step in view
  new ResizeObserver(() => { const w = track.clientWidth; if (w && w !== wide) { wide = w; track.scrollTo({ left: at * w, behavior: "instant" }); } }).observe(track);
  track.addEventListener("scroll", () => { const i = Math.round(track.scrollLeft / (track.clientWidth || 1)); if (i !== at) mark(i); }, { passive: true });
  track.addEventListener("scrollend", () => (aim = at));
});

/* players: .wait dims the steps until the player is on screen, .run plays them once, then they rest on the finished state */
const PLAYERS = ".flow,.chat,.play:not(.rest),.crm";
const play = (el) => { if (calm) return; el.classList.remove("wait", "run"); void el.offsetWidth; el.classList.add("run"); };
if (!calm && "IntersectionObserver" in window) {
  const see = new IntersectionObserver((list) => list.forEach((e) => { if (e.isIntersecting) { see.unobserve(e.target); play(e.target); } }), { threshold: 0.35 });
  $$(PLAYERS).forEach((el) => { el.classList.add("wait"); see.observe(el); });
}
$$("[data-show]").forEach((b) => b.addEventListener("click", () => {
  const group = $$("[data-show]", b.parentNode);
  press(group, b);
  b.parentNode.style.setProperty("--at", group.indexOf(b));
  $$("[data-flow]", b.closest("section")).forEach((x) => { x.hidden = x.dataset.flow !== b.dataset.show; if (!x.hidden) play(x); });
}));
$$(".again").forEach((b) => { if (calm) b.hidden = true; b.addEventListener("click", () => $$(PLAYERS, b.closest("section")).filter((x) => x.offsetParent).forEach(play)); });

/* leads: the next one goes to whoever has the fewest */
$$("[data-router]").forEach((root) => {
  const queue = [["Omar Aziz", "a CSV file"], ["Grace Lim", "your website form"], ["Jon Bell", "another tool"], ["Ana Costa", "your website form"], ["Will Tran", "a phone call you typed in"]];
  const mates = $$("[data-mate]", root), note = $(".route-note", root), first = mates.map((m) => $("ul", m).innerHTML), firstNote = note.textContent;
  let turn = 0;
  $("[data-send]", root).addEventListener("click", (e) => {
    $$(".new", root).forEach((x) => x.classList.remove("new", "landed"));
    if (turn === queue.length) { turn = 0; mates.forEach((m, i) => ($("ul", m).innerHTML = first[i])); note.textContent = firstNote; e.target.textContent = "Send in a lead"; return; }
    const [who, from] = queue[turn++];
    const mate = mates.reduce((a, b) => ($$("li", b).length < $$("li", a).length ? b : a)), had = $$("li", mate).length;
    const li = document.createElement("li"); li.textContent = who; li.className = "new landed"; $("ul", mate).append(li);
    note.textContent = `${who} came from ${from}. This lead goes to ${mate.dataset.mate}, who had ${had} open.`;
    if (turn === queue.length) e.target.textContent = "Start over";
  });
});

/* booking: the chosen time closes and the reminders follow it */
$$("[data-booker]").forEach((root) => {
  const buttons = $$("[data-time]", root), hourBefore = (t) => { const [, h, m, half] = t.match(/(\d+):(\d+) (am|pm)/), n = (+h % 12) + (half === "pm" ? 12 : 0) - 1; return `${n % 12 || 12}:${m} ${n < 12 ? "am" : "pm"}`; };
  buttons.forEach((b) => b.addEventListener("click", () => {
    press(buttons, b); $$("[data-slot]", root).forEach((x) => (x.textContent = b.dataset.time)); $("[data-hour]", root).textContent = hourBefore(b.dataset.time); play($(".after", root));
  }));
});

/* invoice: reminders after the payment day are not sent */
$$("[data-chasing]").forEach((root) => {
  const buttons = $$("[data-paid]", root);
  buttons.forEach((b) => b.addEventListener("click", () => {
    press(buttons, b);
    $$("[data-day]", root).forEach((li) => { const off = +li.dataset.day > +b.dataset.paid; li.classList.toggle("off", off); $("em", li).textContent = off ? "Not sent" : "Sent"; });
    const result = $(".result", root); result.classList.toggle("late", b.dataset.paid === "99"); $("span", result).textContent = b.dataset.text; play($(".days", root));
  }));
});

/* pricing: monthly or yearly */
$$(".pricing").forEach((root) => {
  const buttons = $$("[data-bill]", root);
  buttons.forEach((b) => b.addEventListener("click", () => { press(buttons, b); $$("[data-month]", root).forEach((x) => (x.textContent = x.dataset[b.dataset.bill])); }));
});

/* features: pointing at a name, or moving to it with the keyboard, shows its screen */
$$("[data-jobs]").forEach((root) => {
  const names = $$("li", root), peeks = $$("[data-peek]", root);
  const pick = (i) => {
    if (!peeks[i].hidden) return;
    names.forEach((n, k) => n.classList.toggle("on", k === i));
    peeks.forEach((p, k) => (p.hidden = k !== i));
    play($(".crm", peeks[i]));
  };
  names.forEach((n, i) => { n.addEventListener("pointerenter", () => pick(i)); n.addEventListener("focusin", () => pick(i)); });
});

/* one history: a channel button picks out its part */
$$("[data-history]").forEach((root) => {
  const buttons = $$("[data-channel]", root);
  buttons.forEach((b) => b.addEventListener("click", () => {
    press(buttons, b);
    $("ol", root).classList.remove("wait", "run");
    $$("[data-part]", root).forEach((li) => { const all = b.dataset.channel === "all", on = li.dataset.part === b.dataset.channel; li.classList.toggle("dim", !all && !on); li.classList.toggle("lit", on); });
  }));
});

/* contact: the Careers link starts on "Something else"; buying or help fills in the subject */
if ($(".cp-form") && new URLSearchParams(location.search).get("intent") === "careers") $('[name="topic"]').value = "other";
const topics = $$("[data-topic]");
if (topics.length) {
  const field = $('[name="topic"]'), match = () => topics.forEach((b) => b.setAttribute("aria-pressed", b.dataset.topic === field.value));
  topics.forEach((b) => b.addEventListener("click", () => { field.value = b.dataset.topic; match(); $('[name="firstName"]').focus(); }));
  field.addEventListener("change", match);
  field.form.addEventListener("reset", () => setTimeout(match));
}
}
