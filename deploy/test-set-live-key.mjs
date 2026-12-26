import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'set-live-key.py');
const dir = mkdtempSync(path.join(tmpdir(), 'set-live-key-'));
const file = path.join(dir, '.env');
const KEY = `sk-ant-test-${'a'.repeat(40)}`; // made up
const run = (value, target = file, name = 'ANTHROPIC_API_KEY') => {
  const r = spawnSync('python3', [script, target, name], { input: value, encoding: 'utf8' });
  assert.ok(!`${r.stdout}${r.stderr}`.includes(KEY), 'the key must never be printed');
  return r.status;
};
const start = (text) => { writeFileSync(file, text); chmodSync(file, 0o640); };
try {
  start('A=1\nSECRET="x y#z"\n# ANTHROPIC_API_KEY=note\nB=2');
  assert.equal(run(`${KEY}\n`), 0);
  assert.equal(readFileSync(file, 'utf8'), `A=1\nSECRET="x y#z"\n# ANTHROPIC_API_KEY=note\nB=2\nANTHROPIC_API_KEY=${KEY}\n`);
  assert.equal(statSync(file).mode & 0o777, 0o640);
  assert.equal(run(KEY), 0); // the same key again changes nothing
  assert.equal(readFileSync(file, 'utf8').split(KEY).length, 2);

  start('ANTHROPIC_API_KEY=\nA=1\nexport ANTHROPIC_API_KEY=old\n');
  assert.equal(run(KEY), 0);
  assert.equal(readFileSync(file, 'utf8'), `ANTHROPIC_API_KEY=${KEY}\nA=1\n`);

  start('A=1\n');
  for (const bad of ['', 'hello', `${KEY}\nJWT_ACCESS_SECRET=evil`, `${KEY} x`]) assert.equal(run(bad), 1);
  assert.equal(run(KEY, file, 'JWT_ACCESS_SECRET'), 2);
  assert.equal(run(KEY, path.join(dir, 'missing')), 1);
  assert.equal(readFileSync(file, 'utf8'), 'A=1\n');

  symlinkSync(file, path.join(dir, 'link'));
  assert.equal(run(KEY, path.join(dir, 'link')), 0);
  assert.ok(readFileSync(file, 'utf8').includes(KEY));
  assert.deepEqual(readdirSync(dir).sort(), ['.env', 'link']); // nothing left behind
  console.log('PASS the live key is set safely');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
