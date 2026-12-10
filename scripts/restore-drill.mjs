#!/usr/bin/env node
/**
 * Dashboard restore drill helper (phase 5).
 *
 * Default: verify storage + sqlite are readable (safe, non-destructive).
 *   node scripts/restore-drill.mjs
 *
 * Relink on-disk bundles → runs.storage_path:
 *   node scripts/restore-drill.mjs --relink
 *
 * Aggressive (moves sqlite aside so puller rebuilds meta):
 *   node scripts/restore-drill.mjs --reset-db
 *
 * Env: HEIMDALL_DB, HEIMDALL_STORAGE, HEIMDALL_AGE_KEY_PATH
 */
import { existsSync, renameSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const dashboardRoot = join(here, '../dashboard');

const resetDb = process.argv.includes('--reset-db');
const doRelink = process.argv.includes('--relink');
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

function openSqlite(path, { readonly = false } = {}) {
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch {
    Database = require(join(dashboardRoot, 'node_modules/better-sqlite3'));
  }
  return new Database(path, readonly ? { readonly: true, fileMustExist: true } : undefined);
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
    const db = openSqlite(dbPath, { readonly: true });
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
      .all()
      .map((r) => r.name);
    db.close();
    ok(`sqlite tables: ${tables.join(', ') || '(none)'}`);
  } catch (err) {
    warn(`could not open sqlite with better-sqlite3: ${err.message}`);
  }
} else {
  warn(`sqlite missing: ${dbPath}`);
}

if (resetDb && existsSync(dbPath)) {
  if (process.argv.includes('--dry-run')) {
    warn(`would rename ${dbPath} → ${dbPath}.bak.<ts>`);
  } else {
    const bak = `${dbPath}.bak.${Date.now()}`;
    renameSync(dbPath, bak);
    ok(`moved sqlite → ${bak}; restart puller to refill from collector`);
  }
} else if (resetDb) {
  warn('nothing to reset (sqlite already absent)');
}

if (doRelink && existsSync(dbPath) && existsSync(storage)) {
  try {
    const { relinkStorage } = await import(
      pathToFileURL(join(dashboardRoot, 'libraries/relink.js')).href
    );
    const db = openSqlite(dbPath);
    db.exec(readFileSync(join(dashboardRoot, 'schema.sql'), 'utf8'));
    const result = relinkStorage(db, storage);
    db.close();
    ok(`relink scanned=${result.scanned} linked=${result.linked}`);
  } catch (err) {
    fail(`relink: ${err.message}`);
  }
}

console.log(report.join('\n'));
if (dryOnly && !resetDb && !doRelink) {
  console.log('\n(non-destructive check only; pass --reset-db or --relink)');
}
