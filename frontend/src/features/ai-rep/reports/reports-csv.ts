// CSV export of the Results tab. A cell that a spreadsheet could read as a formula (it starts with = + - @, a tab or a
// carriage return) gets a leading apostrophe, so nothing a lead typed (a product name, a company) can run in Excel.
import type { ResultsReport } from "./reports-service";

const FORMULA_START = /^[=+\-@\t\r]/;

/** One safe CSV cell: formula characters neutralised, quotes doubled, the cell quoted when it needs to be. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Numbers are written as they are (a negative number is a number, not a formula); only text is neutralised.
  if (typeof value !== "number" && FORMULA_START.test(text)) text = `'${text}`;
  if (typeof value === "number" && !Number.isFinite(value)) text = "";
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: unknown[]): string => cells.map(csvCell).join(",");

const pct = (r: number | null): string | number => (r === null ? "not measured" : Math.round(r * 1000) / 10);

/** The whole report as one CSV: a section per block, a blank line between them. */
export function buildResultsCsv(report: ResultsReport): string {
  const out: string[] = [];
  const section = (title: string, header: string[], rows: unknown[][]) => {
    if (out.length) out.push("");
    out.push(csvLine([title]));
    out.push(csvLine(header));
    for (const row of rows) out.push(csvLine(row));
  };
  out.push(csvLine(["AI Sales Rep results", `${report.range.from} to ${report.range.to}`, report.range.timezone]));
  section("Funnel", ["Stage", "Leads", "% of enrolled", "% of previous stage"], report.funnel.stages.map((s) => [s.label, s.count, pct(s.pctOfEnrolled), pct(s.pctOfPrevious)]));
  const c = report.channels;
  section(
    "Email",
    ["Sent", "Automatic replies", "Tracked", "Opened", "Open rate %", "Leads emailed", "Leads replied", "Reply rate %"],
    [[c.email.sent, c.email.autoReplies, c.email.tracked, c.email.opened, pct(c.email.openRate), c.email.leadsEmailed, c.email.leadsReplied, pct(c.email.replyRate)]],
  );
  section(
    "Calls",
    ["Placed", "Answered", "Answer rate %", "Average seconds", "Total minutes"],
    [[c.calls.placed, c.calls.answered, pct(c.calls.answerRate), c.calls.averageSeconds ?? "not measured", c.calls.totalMinutes]],
  );
  section("Call outcomes", ["Outcome", "Calls"], Object.entries(c.calls.outcomes).map(([k, v]) => [k, v]));
  section(
    "Messages",
    ["Channel", "Sent", "Delivered", "Failed", "Delivery rate %", "Leads messaged", "Leads replied", "Reply rate %"],
    (["sms", "whatsapp"] as const).map((k) => [k === "sms" ? "SMS" : "WhatsApp", c[k].sent, c[k].delivered, c[k].failed, pct(c[k].deliveryRate), c[k].leadsMessaged, c[k].leadsReplied, pct(c[k].replyRate)]),
  );
  section(
    "By product",
    ["Product", "Enrolled", "Contacted", "Replied", "Interested", "Meetings", "Reply rate %", "Interested rate %"],
    report.products.map((p) => [p.product ?? "(none chosen)", p.enrolled, p.contacted, p.replied, p.interested, p.meetings, pct(p.replyRate), pct(p.interestedRate)]),
  );
  section("By step", ["Channel", "Step", "Sent", "Replies", "Reply rate %"], report.steps.map((s) => [s.channel, s.step, s.sent, s.replies, pct(s.replyRate)]));
  section("Calls by hour (lead local time)", ["Hour", "Placed", "Answered", "Answer rate %"], report.time.byHour.filter((b) => b.placed > 0).map((b) => [b.hour, b.placed, b.answered, pct(b.answerRate)]));
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  section("Calls by weekday (lead local time)", ["Weekday", "Placed", "Answered", "Answer rate %"], report.time.byWeekday.filter((b) => b.placed > 0).map((b) => [days[b.weekday], b.placed, b.answered, pct(b.answerRate)]));
  if (report.bestTime) {
    const b = report.bestTime;
    section(
      `Best time to call (last ${b.lookbackDays} days, needs ${b.minimumAnswered} answered calls)`,
      ["Switched on", "Answered calls", "Enough data", "Best hours (lead local time)", "Retries at the best hour in the period", "Retries alternating in the period"],
      [[b.enabled ? "yes" : "no", b.answeredCalls, b.ready ? "yes" : "no", b.topHours.map((h) => `${String(h.hour).padStart(2, "0")}:00 ${pct(h.answerRate)}% of ${h.placed}`).join("; "), b.retries.bestHour, b.retries.alternate]],
    );
  }
  if (report.introTest) {
    const t = report.introTest;
    const status = !t.enabled ? "off" : t.winner ? `version ${t.winner} picked` : t.ready ? "ready to pick" : "not enough data yet";
    section(
      `Intro test (whole test since ${t.startedAt ? t.startedAt.slice(0, 10) : "not started"}, needs ${t.minimumSends} sends per version; ${status})`,
      ["Version", "Opening approach", "First emails sent", "Leads replied", "Reply rate %", "Interested replies", "Interested rate %", "Leading", "Picked"],
      t.variants.map((v) => [v.variant, v.text, v.sends, v.replied, pct(v.replyRate), v.positive, pct(v.positiveRate), t.leader === v.variant ? "yes" : "no", t.winner === v.variant ? "yes" : "no"]),
    );
  }
  if (report.threadMatch) {
    const m = report.threadMatch;
    section(
      "Reply matching by thread (email replies in the period)",
      ["Switched on", "Email replies", "Linked by thread from another address", "Leads linked by thread"],
      [[m.enabled ? "yes" : "no", m.emailReplies, m.byThread, m.leadsByThread]],
    );
  }
  if (report.reengage) {
    const e = report.reengage;
    section(
      "Written to again after a quiet period (leads started again in the period)",
      ["Switched on", "Started again", "First emails sent", "Replied or answered", "Interested", "Meetings", "Waiting for their date today"],
      [[e.enabled ? "yes" : "no", e.reengaged, e.firstEmails, e.replied, e.interested, e.meetings, e.waiting]],
    );
  }
  if (report.gaps) {
    const g = report.gaps;
    const value = (v: number | null) => v ?? "not measured";
    section(
      "Questions the AI could not answer (email, SMS and WhatsApp, in the period)",
      ["Switched on", "Passed to you", "Different questions", "Leads", "Open now", "Answered in the period"],
      [[g.enabled ? "yes" : "no", value(g.handovers), value(g.questions), value(g.leads), value(g.openNow), value(g.answered)]],
    );
    if (g.top.length) section("Most asked unanswered questions", ["Question", "Times asked", "Leads", "Status"], g.top.map((q) => [q.question, q.timesAsked, q.leadCount, q.status.toLowerCase()]));
  }
  section("Opt-outs", ["Channel", "Contacted", "Opted out", "Rate %", "Warning level %", "Above warning level"], report.optOuts.map((o) => [o.channel, o.contacted, o.optedOut, pct(o.rate), Math.round(o.threshold * 1000) / 10, o.warning ? "yes" : "no"]));
  section("Meetings", ["Booked", "Cancelled", "Booked on calls"], [[report.meetings.booked, report.meetings.cancelled, report.meetings.bookedOnCalls]]);
  section("Meetings by source", ["Source", "Meetings"], Object.entries(report.meetings.bySource).map(([k, v]) => [k, v]));
  section("Lookups during calls", ["Tool", "Used", "Answered"], report.callTools.byTool.map((t) => [t.tool, t.count, t.succeeded]));
  section(
    `Cost estimate (${report.cost.currency})`,
    ["Item", "Quantity", "Unit", "Price", "Amount"],
    [...report.cost.lines.map((l) => [l.label, l.quantity ?? "not measured", l.unit, l.price ?? "not entered", l.amount ?? "not measured"]), ["Total (estimate)", "", "", "", report.cost.total ?? "not measured"]],
  );
  section("Actions the AI took", ["Action", "Count"], [...report.timeSaved.breakdown.map((b) => [b.label, b.count]), ["Total", report.timeSaved.actions]]);
  return out.join("\r\n") + "\r\n";
}

export function csvFileName(report: Pick<ResultsReport, "range">): string {
  return `ai-sales-rep-results-${report.range.from}-to-${report.range.to}.csv`;
}

/** Starts the download in the browser (a Blob, no server round trip). */
export function downloadCsv(report: ResultsReport): void {
  const blob = new Blob(["﻿" + buildResultsCsv(report)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = csvFileName(report);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
