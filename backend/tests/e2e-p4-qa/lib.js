// Shared by the server-side steps and the browser script: the real API, the control port and the throwaway database.
const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('@prisma/client');

const API = 'http://127.0.0.1:3420/api/v1';
const CTL = 'http://127.0.0.1:3427';
const DB = process.env.E2E_DB || 'zodo_qa2_e2e';
const prisma = new PrismaClient({ datasources: { db: { url: `postgresql://abhishek@localhost:5432/${DB}` } } });
const PASSWORD = 'E2e-only-Passw0rd!'; // made up, for accounts that exist only in the throwaway database
const results = [];

async function call(token, method, url, body) {
  const res = await fetch(`${url.startsWith('http') ? '' : API}${url}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* CSV or ics */ }
  return { status: res.status, data: data && data.success !== undefined && data.data !== undefined ? data.data : data, text, raw: data };
}
/** Stops the run with the answer when a set-up request fails. */
async function must(token, method, url, body) {
  const r = await call(token, method, url, body);
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${r.text.slice(0, 400)}`);
  return r.data;
}
const control = async (route, body) => {
  const res = await fetch(`${CTL}/${route}`, { method: 'POST', body: JSON.stringify(body || {}) });
  const data = await res.json();
  if (res.status >= 300) throw new Error(`control ${route}: ${data.message}\n${data.stack || ''}`);
  return data;
};
const state = () => control('state');
const run = async (fn, now, arg) => (await control('run', { fn, now: now && now.toISOString(), arg })).result;

function check(id, name, ok, detail) {
  results.push({ id, name, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${ok || detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 600)}`}`);
}

const idsFile = (work) => path.join(work, 'ids.json');
const save = (work, value) => fs.writeFileSync(idsFile(work), JSON.stringify(value, null, 2));

module.exports = { API, prisma, PASSWORD, results, call, must, control, state, run, check, save, idsFile };
