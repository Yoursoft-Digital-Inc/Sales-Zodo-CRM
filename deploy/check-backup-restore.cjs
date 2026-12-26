#!/usr/bin/env node
// Proves that the newest database backup can be restored.
// Restores it into a temporary PostgreSQL of its own (private folder, no network port), compares it with the
// live database by reading only, then removes the temporary one. The live database is never written to.
// Prints names and counts only, never settings or data.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');
const { pipeline } = require('stream/promises');

const APP_DIR = process.env.SALES_CRM_APP_DIR || '/var/www/sales-zodo-crm';
const BACKEND = path.join(APP_DIR, 'backend');
const NAME = /^\d{8}T\d{6}Z\.dump$/;
const MAX_AGE_HOURS = 3;
// A few rows may be added or removed on the live site between the backup and this check.
const COUNTED = ['Tenant', 'User', 'Lead', 'Email', 'AiRepEnrollment', 'AiRepSuppression', 'EmailSuppression', '_prisma_migrations'];

function fail(message) { throw new Error(message); }

function run(command, args, env, input) {
  const result = spawnSync(command, args, { env: { ...process.env, LC_ALL: 'C', ...env }, encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) fail(`${path.basename(command)} could not start: ${result.error.code}`);
  // Tool messages can quote connection details or data, so only the exit code is reported.
  if (result.status !== 0) fail(`${path.basename(command)} failed with exit code ${result.status}`);
  return result.stdout.trim();
}

function serverTools() {
  const roots = process.env.PG_BIN_DIR ? [process.env.PG_BIN_DIR]
    : fs.readdirSync('/usr/lib/postgresql').sort((a, b) => Number(b) - Number(a)).map((v) => `/usr/lib/postgresql/${v}/bin`);
  return roots.find((dir) => fs.existsSync(path.join(dir, 'initdb'))) || fail('PostgreSQL server tools were not found');
}

// The server's temp folder can be a small disk of its own (or memory), so the first folder with enough room is used.
function roomyFolder(needed) {
  const folders = process.env.RESTORE_TMP ? [process.env.RESTORE_TMP] : [os.homedir(), '/var/tmp', os.tmpdir()];
  const gigabytes = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  const seen = [];
  for (const folder of folders) {
    try {
      fs.accessSync(folder, fs.constants.W_OK);
      const disk = fs.statfsSync(folder);
      const free = disk.bavail * disk.bsize;
      if (free >= needed) return folder;
      seen.push(gigabytes(free));
    } catch { seen.push('not usable'); }
  }
  return fail(`Not enough free disk for a safe restore check: ${gigabytes(needed)} needed, found ${seen.join(', ')}`);
}

async function newestDump(client, s3, bucket) {
  const names = [];
  let token;
  do {
    const page = await client.send(new s3.ListObjectsV2Command({ Bucket: bucket, Prefix: 'backups/database/', ContinuationToken: token }));
    for (const item of page.Contents || []) if (NAME.test(path.basename(item.Key))) names.push({ key: item.Key, size: item.Size });
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  names.sort((a, b) => (a.key < b.key ? 1 : -1));
  return names[0] || fail('No database backup was found');
}

function ageHours(key) {
  const [, y, mo, d, h, mi, s] = path.basename(key).match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/);
  return (Date.now() - Date.UTC(+y, mo - 1, +d, +h, +mi, +s)) / 3600000;
}

async function main() {
  const load = createRequire(path.join(fs.realpathSync(path.join(BACKEND, 'dist')), 'check.js'));
  const env = load('dotenv').parse(fs.readFileSync(path.join(BACKEND, '.env')));
  const s3 = load('@aws-sdk/client-s3');
  const client = new s3.S3Client({
    endpoint: env.RECORDING_S3_ENDPOINT || fail('Object storage is not configured on this server'),
    region: env.RECORDING_S3_REGION || 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: env.RECORDING_S3_ACCESS_KEY_ID, secretAccessKey: env.RECORDING_S3_SECRET_ACCESS_KEY },
  });
  const url = new URL(env.DATABASE_URL || fail('DATABASE_URL is missing'));
  const live = {
    PGHOST: url.hostname, PGPORT: url.port || '5432', PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGOPTIONS: '-c default_transaction_read_only=on',
    ...(url.searchParams.get('sslmode') ? { PGSSLMODE: url.searchParams.get('sslmode') } : {}),
  };

  const bin = serverTools();
  let work;
  let data;
  let started = false;
  try {
    const dump = await newestDump(client, s3, env.RECORDING_S3_BUCKET);
    const age = ageHours(dump.key);
    if (age > MAX_AGE_HOURS) fail(`The newest backup is ${age.toFixed(1)} hours old. Take a fresh one first`);

    const liveBytes = Number(run('psql', ['-XAtc', 'select pg_database_size(current_database())'], live));
    // The socket path has a short length limit, so the folder sits directly under the chosen one.
    work = fs.mkdtempSync(path.join(roomyFolder(liveBytes * 2 + dump.size + 3 * 1024 ** 3), 'zrc-'));
    data = path.join(work, 'd');

    const file = path.join(work, 'copy.dump');
    const saved = await client.send(new s3.GetObjectCommand({ Bucket: env.RECORDING_S3_BUCKET, Key: dump.key }));
    await pipeline(saved.Body, fs.createWriteStream(file, { mode: 0o600 }));

    run(path.join(bin, 'initdb'), ['-D', data, '-U', 'check', '-A', 'trust', '-E', 'UTF8', '--locale=C'], {});
    run(path.join(bin, 'pg_ctl'), ['-D', data, '-w', '-l', path.join(work, 'log'), '-o',
      `-c listen_addresses='' -c unix_socket_directories='${work}' -c unix_socket_permissions=0700 -c shared_buffers=64MB -c max_connections=10 -c fsync=off`, 'start'], {});
    started = true;
    const copy = { PGHOST: work, PGPORT: '5432', PGUSER: 'check', PGDATABASE: 'restored', PGPASSWORD: '', PGSSLMODE: 'disable', PGOPTIONS: '' };
    run('psql', ['-XAtc', 'create database restored'], { ...copy, PGDATABASE: 'postgres' });
    run('pg_restore', ['--exit-on-error', '--no-owner', '--no-privileges', '-d', 'restored', file], copy);

    const tableCount = "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'";
    const tables = [run('psql', ['-XAtc', tableCount], live), run('psql', ['-XAtc', tableCount], copy)];
    console.log(`Tables: live ${tables[0]}, restored ${tables[1]}`);
    if (tables[0] !== tables[1] || Number(tables[1]) === 0) fail('The restored copy does not have the same tables');

    let wrong = 0;
    for (const table of COUNTED) {
      const exists = `select to_regclass('public."${table}"') is not null`;
      if (run('psql', ['-XAtc', exists], live) !== 't') { console.log(`${table}: not in the live database`); continue; }
      const count = `select count(*) from public."${table}"`;
      const [a, b] = [Number(run('psql', ['-XAtc', count], live)), Number(run('psql', ['-XAtc', count], copy))];
      const close = Math.abs(a - b) <= Math.max(50, a * 0.02) && (a === 0 || b > 0);
      if (!close) wrong += 1;
      // Row counts are business information and these logs may be public, so only the result is printed.
      console.log(`${table}: ${close ? 'matches' : 'DOES NOT MATCH'}`);
    }
    if (wrong) fail(`${wrong} tables do not match the live database`);

    console.log(`Backup reference: ${path.basename(dump.key, '.dump')}`);
    console.log('Restore check passed');
  } finally {
    if (started) spawnSync(path.join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
    if (work) fs.rmSync(work, { recursive: true, force: true });
    client.destroy();
  }

  // Phase 4 calls leads by local time, so this server must know British Columbia's current clock rules.
  const offset = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', timeZoneName: 'longOffset' })
    .formatToParts(new Date('2026-12-28T20:00:00Z')).find((part) => part.type === 'timeZoneName').value;
  console.log(`British Columbia in December: ${offset} (Node ${process.version}, time zone data ${process.versions.tz})`);
}

main().catch((error) => {
  console.error(`Restore check failed: ${error.name === 'Error' ? error.message : error.name}`);
  process.exitCode = 1;
});
