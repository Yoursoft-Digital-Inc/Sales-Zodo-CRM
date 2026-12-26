// src/modules/ai-agent/lead-finder/safe-fetch.ts
// Fetch a public web page for contact lookup: public addresses only (no
// internal network), small pages, short timeouts, and robots.txt obeyed.
import { lookup as lookupCallback, LookupAddress } from 'dns';
import { lookup } from 'dns/promises';
import http from 'http';
import https from 'https';
import { BlockList, isIP, LookupFunction } from 'net';
import { promisify } from 'util';
import { brotliDecompress, gunzip, inflate } from 'zlib';

const UNPACK: Record<string, ((body: Buffer, options: { maxOutputLength: number }) => Promise<Buffer>) | undefined> = { gzip: promisify(gunzip), br: promisify(brotliDecompress), deflate: promisify(inflate) };

const USER_AGENT = 'ZodoCRM-LeadFinder/1.0 (business contact lookup)';
const MAX_BYTES = 600_000;
const MAX_UNPACKED = 3_000_000;

// Everything that is not a public address. An IPv4 rule also covers the same address written as IPv6 (::ffff:7f00:1).
const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) NOT_PUBLIC.addSubnet(net, bits, 'ipv4');
// Loopback and old IPv4 forms, NAT64, 6to4, Teredo, private, link-local, multicast.
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['2001::', 32], ['fc00::', 7], ['fe80::', 9], ['ff00::', 8]] as const) {
    NOT_PUBLIC.addSubnet(net, bits, 'ipv6');
}

export function privateAddress(address: string): boolean {
    const plain = address.split('%')[0];
    const family = isIP(plain);
    return !family || NOT_PUBLIC.check(plain, family === 6 ? 'ipv6' : 'ipv4');
}

export async function assertPublicUrl(raw: string): Promise<URL> {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only public web pages can be read.');
    if (url.port && !['80', '443'].includes(url.port)) throw new Error('Only standard web ports are allowed.');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error('Only public web pages can be read.');
    const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
    if (!addresses.length || addresses.some(({ address }) => privateAddress(address))) throw new Error('Only public web pages can be read.');
    return url;
}

/** The connection's own name lookup: the address that is checked is the address that is used. */
const publicLookup = ((host, options, callback) => {
    lookupCallback(host, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
        const done = callback as (e: Error | null, a?: string | LookupAddress[], family?: number) => void;
        if (error) return done(error);
        if (!addresses.length || addresses.some((a) => privateAddress(a.address))) return done(new Error('Only public web pages can be read.'));
        return (options as { all?: boolean }).all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family);
    });
}) as LookupFunction;

interface Page { status: number; location: string; type: string; text: string }

/** One request, without following redirects. Only for an address that assertPublicUrl let through. */
export function readPage(url: URL, timeoutMs: number): Promise<Page> {
    return new Promise((resolve, reject) => {
        const request = (url.protocol === 'https:' ? https : http).request(url, {
            agent: false,
            lookup: publicLookup,
            signal: AbortSignal.timeout(timeoutMs),
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br' },
        }, (response) => {
            const status = response.statusCode ?? 0;
            const location = response.headers.location ?? '';
            const type = String(response.headers['content-type'] ?? '');
            const finish = (text: string) => { resolve({ status, location, type, text }); request.destroy(); };
            if ((status >= 300 && status < 400 && location) || (type && !/text|html|xml/.test(type))) return finish('');
            const unpack = UNPACK[String(response.headers['content-encoding'] ?? '').toLowerCase()];
            const chunks: Buffer[] = [];
            let total = 0;
            response.on('data', (chunk: Buffer) => {
                if (total >= MAX_BYTES) return;
                chunks.push(chunk);
                total += chunk.length;
                if (total < MAX_BYTES) return;
                if (unpack) {
                    reject(new Error('The page is too large.'));
                    request.destroy();
                } else finish(Buffer.concat(chunks).subarray(0, MAX_BYTES).toString('utf8'));
            });
            response.on('end', () => {
                if (total >= MAX_BYTES) return;
                const body = Buffer.concat(chunks);
                if (!unpack) return finish(body.toString('utf8'));
                // A few bytes can unpack to gigabytes: past the limit it stops with an error.
                unpack(body, { maxOutputLength: MAX_UNPACKED }).then((out) => finish(out.subarray(0, MAX_BYTES).toString('utf8')), reject);
            });
            response.on('error', reject);
        });
        request.on('error', reject);
        request.end();
    });
}

/** GET a page, following up to 3 redirects, each hop re-checked. */
export async function safeGet(raw: string, timeoutMs = 6000): Promise<{ url: URL; status: number; text: string; type: string }> {
    let url = await assertPublicUrl(raw);
    for (let hop = 0; hop < 4; hop++) {
        const page = await readPage(url, timeoutMs);
        if (page.status >= 300 && page.status < 400 && page.location) {
            url = await assertPublicUrl(new URL(page.location, url).toString());
            continue;
        }
        return { url, status: page.status, text: page.text, type: page.type };
    }
    throw new Error('Too many redirects.');
}

/** `*` is any text, a final `$` is the end. Read once from left to right: a rule from outside must never cost much time. */
function matchesRule(rule: string, path: string): boolean {
    const anchored = rule.endsWith('$');
    const parts = (anchored ? rule.slice(0, -1) : rule).split('*');
    if (!path.startsWith(parts[0])) return false;
    let at = parts[0].length;
    if (parts.length === 1) return !anchored || at === path.length;
    const last = anchored ? parts.pop() as string : '';
    for (const part of parts.slice(1)) {
        const found = path.indexOf(part, at);
        if (found < 0) return false;
        at = found + part.length;
    }
    return !anchored || (path.endsWith(last) && path.length - last.length >= at);
}

/** Which paths a robots.txt allows for user-agent * (and ours). Longest matching rule wins; Allow wins ties. */
export function robotsTxtAllows(text: string, paths: string[]): Record<string, boolean> {
    const rules: Array<{ allow: boolean; path: string }> = [];
    let applies = false;
    let inAgents = false;
    for (const line of text.split(/\r?\n/)) {
        const clean = line.replace(/#.*/, '').trim();
        const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(clean);
        if (!match) continue;
        const field = match[1].toLowerCase();
        const value = match[2].trim();
        if (field === 'user-agent') {
            if (!inAgents) applies = false;
            inAgents = true;
            if (value === '*' || /zodocrm/i.test(value)) applies = true;
            continue;
        }
        inAgents = false;
        if (applies && (field === 'disallow' || field === 'allow') && value) rules.push({ allow: field === 'allow', path: value });
    }
    const allow: Record<string, boolean> = {};
    for (const path of paths) {
        let best: { allow: boolean; path: string } | null = null;
        for (const rule of rules) {
            if (matchesRule(rule.path, path) && (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow))) best = rule;
        }
        allow[path] = best ? best.allow : true;
    }
    return allow;
}

/** robots.txt rules for user-agent * (and ours); a missing robots.txt allows all. */
export async function robotsAllows(origin: URL, paths: string[]): Promise<Record<string, boolean>> {
    try {
        const res = await safeGet(new URL('/robots.txt', origin).toString(), 4000);
        if (res.status >= 400) return Object.fromEntries(paths.map((p) => [p, true]));
        return robotsTxtAllows(res.text, paths);
    } catch {
        return Object.fromEntries(paths.map((p) => [p, true]));
    }
}
