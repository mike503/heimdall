#!/usr/bin/env node
/**
 * Dashboard restore drill helper (phase 5).
 *
 * Default: verify storage + sqlite are readable (safe, non-destructive).
 *   node scripts/restore-drill.mjs
 *
 * Aggressive (moves sqlite aside so puller rebuilds meta):
 *   node scripts/restore-drill.mjs --reset-db
 *
 * Env: HEIMDALL_DB, HEIMDALL_STORAGE, HEIMDALL_AGE_KEY_PATH
 */
import { existsSync, renameSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const resetDb = process.argv.includes('--reset-db');
const dryOnly = process.argv.includes('--dry-run') || !resetDb;

const dbPath = resolve(process.env.HEIMDALL_DB || '/data/heimdall.sqlite');
const storage = resolve(process.env.HEIMDALL_STORAGE || '/data/runs');
const ageKey = resolve(process.env.HEIMDALL_AGE_KEY_PATH || '/data/age.key');

const report = [];
function ok(msg) {
  report.push(`OK  ${msg}`);
}
function warn(msg) {
  report.push(`WARN ${msg}`);
}
function fail(msg) {
  report.push(`FAIL ${msg}`);
}

if (existsSync(storage)) {
  let n = 0;
  try {
    n = readdirSync(storage).length;
  } catch (err) {
    fail(`storage unreadable: ${err.message}`);
  }
  ok(`storage ${storage} (${n} entries)`);
} else {
  warn(`storage missing: ${storage}`);
}

if (existsSync(ageKey)) {
  ok(`age key present: ${ageKey}`);
} else {
  warn(`age key missing: ${ageKey}`);
}

if (existsSync(dbPath)) {
  const sz = statSync(dbPath).size;
  ok(`sqlite ${dbPath} (${sz} bytes)`);
  try {
    const Database = require('better-sqlite3');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
      .all()
      .map((r) => r.name);
    db.close();
    ok(`sqlite tables: ${tables.join(', ') || '(none)'}`);
  } catch (err) {
    // better-sqlite3 may only be resolvable from dashboard/
    try {
      const Database = require(join(
        dirname(new URL(import.meta.url).pathname),
        '../dashboard/node_modules/better-sqlite3',
      ));
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      const n = db.prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'`).get().c;
      db.close();
      ok(`sqlite opens (${n} tables)`);
    } catch (err2) {
      warn(`could not open sqlite with better-sqlite3: ${err2.message}`);
    }
  }
} else {
  warn(`sqlite missing: ${dbPath}`);
}

if (resetDb && existsSync(dbPath)) {
  if (dryOnly && process.argv.includes('--dry-run')) {
    warn(`would rename ${dbPath} → ${dbPath}.bak.<ts>`);
  } else {
    const bak = `${dbPath}.bak.${Date.now()}`;
    renameSync(dbPath, bak);
    ok(`moved sqlite → ${bak}; restart puller to refill from collector`);
  }
} else if (resetDb) {
  warn('nothing to reset (sqlite already absent)');
}

console.log(report.join('\n'));
console.log(
  dryOnly && !resetDb
    ? '\n(non-destructive check only; pass --reset-db to move sqlite aside)'
    : '',
);
