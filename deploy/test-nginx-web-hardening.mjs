// Runs the real nginx on a copy of the server's layout. Needs nginx and openssl; never touches /etc/nginx.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { apply, hardenSource, unhardenSource } from "./nginx-web-hardening.mjs";

const dir = mkdtempSync(path.join(os.tmpdir(), "sales-nginx-"));
chmodSync(dir, 0o755); // nginx workers run as another user
const root = path.join(dir, "etc");
const www = path.join(dir, "www");
const port = 8443;
for (const folder of ["etc/sites-enabled", "etc/conf.d", "etc/snippets", "www/assets", "logs"]) mkdirSync(path.join(dir, folder), { recursive: true });
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=sales.zodo.ca", "-keyout", `${dir}/k.pem`, "-out", `${dir}/c.pem`], { stdio: "ignore" });
writeFileSync(`${www}/index.html`, `<html><script src="/assets/index-a.js"></script>${"x".repeat(2000)}</html>`);
writeFileSync(`${www}/assets/index-a.js`, "console.log(1);".repeat(5000));
// "listen 443" is what the tool looks for; the test server listens on another port as well.
const site = `# server { comment }
server { listen 127.0.0.1:8080; server_name sales.zodo.ca; return 301 https://$host$request_uri; }
server {
    listen 127.0.0.1:${port} ssl;
    listen 127.0.0.1:443 ssl;
    server_name sales.zodo.ca;
    ssl_certificate ${dir}/c.pem;
    ssl_certificate_key ${dir}/k.pem;
    root ${www};
    location = / { try_files /index.html =404; expires -1; }
    location / { try_files $uri /index.html; }
    location = /index.html { add_header Cache-Control "no-store"; }
    location ~* \\.(js|css|svg)$ { expires 30d; add_header Cache-Control "public, immutable"; }
}
server { listen 127.0.0.1:${port} ssl; server_name other.zodo.ca; ssl_certificate ${dir}/c.pem; ssl_certificate_key ${dir}/k.pem; root ${www}; }
`;
const file = `${root}/sites-enabled/sales`;
writeFileSync(file, site);
writeFileSync(`${dir}/nginx.conf`, `pid ${dir}/nginx.pid; error_log ${dir}/logs/error.log;
events {}
http { access_log off; types { text/html html; application/javascript js; } gzip on;
include ${root}/conf.d/*.conf; include ${root}/sites-enabled/*; }`);

const nginx = (...args) => execFileSync("nginx", ["-c", `${dir}/nginx.conf`, ...args], { stdio: "pipe" });
const get = (url, host = "sales.zodo.ca") => execFileSync("curl", ["-ksS", "--noproxy", "*", "--retry", "3", "--retry-all-errors", "--resolve", `${host}:${port}:127.0.0.1`, "-H", "Accept-Encoding: gzip", "-D", "-", "-o", "/dev/null", `https://${host}:${port}${url}`], { encoding: "utf8" }).toLowerCase();
const pause = () => execFileSync("sleep", ["0.5"]);
const options = { root, backupRoot: `${dir}/backup`, test: () => nginx("-t"), reload: () => { nginx("-s", "reload"); pause(); }, check: () => {} };

try {
  nginx();
  assert.doesNotMatch(get("/assets/index-a.js"), /content-encoding|content-security/);

  apply("install", options);
  const script = get("/assets/index-a.js");
  assert.match(script, /content-encoding: gzip/);
  assert.match(script, /cache-control: public, immutable/);
  assert.match(script, /x-content-type-options: nosniff/);
  const app = get("/leads?tab=1");
  assert.match(app, /cache-control: no-store/);
  assert.match(app, /strict-transport-security/);
  assert.match(app, /script-src 'self' https:\/\/maps/);
  assert.match(app, /frame-ancestors 'self'/);
  assert.equal(app.match(/content-security-policy:/g).length, 1);
  assert.match(get("/forms/abc123?x=1"), /frame-ancestors \*/);
  assert.match(get("/forms/abc123/edit"), /frame-ancestors 'self'/);
  assert.match(get("/"), /script-src 'self' 'unsafe-inline'/);
  assert.match(get("/pricing?ref=a"), /script-src 'self' 'unsafe-inline'/);
  assert.match(get("/blog/an-article-written-later"), /script-src 'self' 'unsafe-inline'/);
  assert.match(get("/pricing-plans"), /script-src 'self' https:\/\/maps/);
  assert.doesNotMatch(get("/", "other.zodo.ca"), /content-security/);

  const once = readFileSync(file, "utf8");
  apply("install", options);
  assert.equal(readFileSync(file, "utf8"), once, "a second run changes nothing");

  apply("remove", options);
  assert.equal(readFileSync(file, "utf8"), site, "remove gives the original file back");
  assert.doesNotMatch(get("/leads"), /content-security/);

  assert.throws(() => apply("install", { ...options, check: () => { throw new Error("bad page"); } }), /bad page/);
  assert.equal(readFileSync(file, "utf8"), site, "a failed check restores the original file");
  assert.equal(existsSync(`${root}/conf.d/sales-zodo-csp-map.conf`), false);

  assert.throws(() => hardenSource("server { listen 443 ssl; server_name sales.zodo.ca www.zodo.ca; }", "/s", "/h"), /another product/);
  assert.equal(unhardenSource(hardenSource(site, "/s", "/h").source, "/s", "/h"), site);
  console.log("nginx compression and security headers: all checks passed");
} finally {
  try { nginx("-s", "stop"); } catch { /* already stopped */ }
  rmSync(dir, { recursive: true, force: true });
}
