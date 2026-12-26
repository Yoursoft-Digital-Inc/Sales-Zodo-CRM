// Read only. Sums up the CRM's warnings and refused requests. Its output goes to a public log, so it prints
// only fixed texts from the source code, route shapes and counts: no names, addresses, ids or values.
import { createReadStream, readFileSync, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";

const [, , sinceArg, releaseArg] = process.argv;
const since = new Date(sinceArg);
const release = new Date(releaseArg);
const app = "/var/www/sales-zodo-crm";
const backend = path.join(app, "backend");

const count = (map, key) => map.set(key, (map.get(key) || 0) + 1);
const show = (title, map, limit = 40) => {
  console.log(`\n${title}: ${[...map.values()].reduce((a, b) => a + b, 0)}`);
  for (const [key, n] of [...map].sort((a, b) => b[1] - a[1]).slice(0, limit)) console.log(`  ${n} x ${key}`);
};
/** Only words that are part of a route in the code survive; every other part (names, ids, tokens) becomes ":x". */
const routeWords = new Set(["api", "v1"]);
const route = (url) => "/" + url.split("?")[0].split("/").filter(Boolean).slice(0, 7).map((part) => (routeWords.has(part) ? part : ":x")).join("/");
/** Where a request came from, without naming a stranger's site: our own hosts, this kind of computer, or "another site". */
const place = (address) => {
  try {
    const { protocol, hostname, port } = new URL(address);
    if (/^([a-z-]+\.)*zodo\.ca$/.test(hostname)) return `${protocol}//${hostname}`;
    if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.|192\.168\.)/.test(hostname)) return `a local computer, port ${port || "default"}`;
    return "another site";
  } catch {
    return "not given";
  }
};
const browser = (line) => (/HeadlessChrome/.test(line) ? "automated browser" : /Electron|Claude/.test(line) ? "desktop app" : /Mobile|Android|iPhone/.test(line) ? "phone browser" : /Mozilla/.test(line) ? "computer browser" : "a program");
const phase = (time) => (time < release ? "before release" : "after release");

// The fixed part of every warning in the code that is running now.
const known = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (entry.name.endsWith(".js")) {
      const code = readFileSync(file, "utf8");
      for (const match of code.matchAll(/\.warn\(\s*(["'`])((?:(?!\1|\$\{).)+)/g)) known.push(match[2]);
      if (/routes?\.js$|app\.js$|index\.js$/.test(entry.name)) for (const match of code.matchAll(/["'`]\/([a-z0-9:/_-]*)["'`]/g)) for (const word of match[1].split("/")) if (/^[a-z][a-z-]+$/.test(word)) routeWords.add(word);
    }
  }
};
walk(path.join(backend, "dist/backend/src"));
known.sort((a, b) => b.length - a.length);

const env = readFileSync(path.join(backend, ".env"), "utf8");
const setting = (env.match(/^LOG_FILE_PATH=(.*)$/m)?.[1] || "logs").trim().replace(/^["']|["']$/g, "");
const logFile = path.resolve(backend, setting, "combined.log");
const groups = { "before release": new Map(), "after release": new Map() };
const slow = { "before release": new Map(), "after release": new Map() };
const minutes = new Map();
const origins = new Map();
for await (const line of createInterface({ input: createReadStream(logFile) })) {
  const match = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \[warn\]: (.*)$/.exec(line);
  if (!match) continue;
  const time = new Date(match[1].replace(" ", "T")); // the server's own time zone, as the log uses
  if (time < since) continue;
  const text = known.find((item) => match[2].startsWith(item)) || "(a text not found in the code)";
  count(groups[phase(time)], text);
  if (text.startsWith("CORS")) count(origins, `${phase(time)}: ${place(/"(?:origin|url)":"([^"]*)"/.exec(match[2])?.[1])}`);
  count(minutes, time.toISOString().slice(11, 15) + "0");
  if (text.startsWith("Slow request")) {
    const url = /"path":"([^"]*)"/.exec(match[2])?.[1] || "";
    const ms = Number(/"duration":"(\d+)ms"/.exec(match[2])?.[1] || 0);
    count(slow[phase(time)], `${/"method":"([A-Z]+)"/.exec(match[2])?.[1] || "?"} ${route(url)} ${ms < 2000 ? "1-2 s" : ms < 5000 ? "2-5 s" : ms < 15000 ? "5-15 s" : "over 15 s"}`);
  }
}
for (const name of Object.keys(groups)) show(`Warnings ${name}`, groups[name]);
show("Refused website origins (CORS warnings)", origins);
for (const name of Object.keys(slow)) show(`Slow requests ${name}`, slow[name]);
console.log("\nWarnings per 10 minutes (UTC):", [...minutes].sort().map(([at, n]) => `${at}=${n}`).join(" "));

// Refused requests are not in the app's log, so take them from nginx where this user may read it.
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const visitors = new Map(); // address -> number; only the number is printed
const visitor = (line) => {
  const address = line.split(" ")[0];
  if (!visitors.has(address)) visitors.set(address, visitors.size + 1);
  return visitors.get(address);
};
const preflights = new Map();
const sameVisitor = new Map();
let files = [];
try { files = readdirSync("/var/log/nginx").filter((name) => name.endsWith("access.log")); } catch { /* not allowed */ }
if (!files.length) console.log("\nnginx access logs: not readable");
for (const [index, name] of files.entries()) {
  const totals = { "before release": new Map(), "after release": new Map() };
  const refused = { "before release": new Map(), "after release": new Map() };
  try {
    for await (const line of createInterface({ input: createReadStream(path.join("/var/log/nginx", name)) })) {
      const match = /\[(\d\d)\/(\w{3})\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)\] "([A-Z]+) (\S+)[^"]*" (\d{3})/.exec(line);
      if (!match) continue;
      const time = new Date(`${match[3]}-${String(months.indexOf(match[2]) + 1).padStart(2, "0")}-${match[1]}T${match[4]}${match[5]}:${match[6]}`);
      if (time < since || !match[8].startsWith("/api/")) continue;
      count(totals[phase(time)], match[9]);
      if (match[9] === "403" && match[7] === "OPTIONS") {
        count(preflights, `${match[4].slice(0, 5)} server time, from ${place(/" \d{3} \S+ "([^"]*)"/.exec(line)?.[1])}, ${browser(line)}, visitor ${visitor(line)}`);
      } else if (visitors.has(line.split(" ")[0]) && Number(match[9]) < 400) count(sameVisitor, `visitor ${visitor(line)}: ${match[9]} from ${place(/" \d{3} \S+ "([^"]*)"/.exec(line)?.[1])}`);
      if (Number(match[9]) >= 400) count(refused[phase(time)], `${match[9]} ${match[7]} ${route(match[8])}`);
    }
  } catch (error) {
    console.log(`\nnginx log ${index + 1}: not readable (${error.code || "error"})`);
    continue;
  }
  for (const period of Object.keys(totals)) {
    if (!totals[period].size) continue;
    show(`nginx log ${index + 1}, API answers ${period}`, totals[period]);
    show(`nginx log ${index + 1}, API refusals ${period}`, refused[period]);
  }
}
show("Refused browser checks by minute", preflights);
show("Other answers to the same visitors, after their first refusal", sameVisitor);
