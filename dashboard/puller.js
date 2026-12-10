#!/usr/bin/env node
/**
 * Outbound pull loop: incremental pings into SQLite; list/pull/verify/decrypt/store
 * encrypted bundles, then DELETE from the collector.
 */
import 'dotenv/config';
import { mkdirSync } from 'fs';
import { getDb, closeDb } from './libraries/db.js';
import { writeLog } from './libraries/common.js';
import {
  deleteRemoteBundle,
  downloadBundle,
  fetchAlerts,
  fetchPings,
  listUnpulledBundles,
} from './libraries/collector.js';
import { storeBundle } from './libraries/bundleStore.js';
import { reconcile } from './libraries/reconcile.js';
import { runAnalyzers } from './libraries/analyzers.js';
import { relinkStorage } from './libraries/relink.js';

const endpoint = process.env.HEIMDALL_ENDPOINT;
const token = process.env.HEIMDALL_COLLECTOR_TOKEN || process.env.HEIMDALL_TOKEN;
const intervalMs = Number(process.env.HEIMDALL_PULL_INTERVAL_MS || 300_000);
const storageRoot = process.env.HEIMDALL_STORAGE || '/data/runs';
const ageKeyPath = process.env.HEIMDALL_AGE_KEY_PATH || '/data/age.key';

function upsertPing(db, p) {
  db.prepare(
    `INSERT INTO pings (
       id, check_slug, host, nonce, phase, outcome, result,
       client_ts, received_at, summary, meta, version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(
    p.id,
    p.check_slug,
    p.host,
    p.nonce,
    p.phase,
    p.outcome ?? null,
    p.result ?? null,
    p.client_ts,
    p.received_at,
    p.summary ?? null,
    typeof p.meta === 'string' ? p.meta : p.meta ? JSON.stringify(p.meta) : null,
    p.version ?? 1,
  );

  if (p.phase === 'end') {
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, finished_at, outcome, result, summary, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(host, nonce) DO UPDATE SET
         check_slug = excluded.check_slug,
         finished_at = excluded.finished_at,
         outcome = excluded.outcome,
         result = excluded.result,
         summary = excluded.summary,
         meta = excluded.meta`,
    ).run(
      p.host,
      p.nonce,
      p.check_slug,
      p.client_ts,
      p.outcome ?? null,
      p.result ?? null,
      p.summary ?? null,
      typeof p.meta === 'string' ? p.meta : p.meta ? JSON.stringify(p.meta) : null,
    );
  } else {
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, started_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(host, nonce) DO UPDATE SET
         check_slug = excluded.check_slug,
         started_at = COALESCE(runs.started_at, excluded.started_at)`,
    ).run(p.host, p.nonce, p.check_slug, p.client_ts);
  }
}

async function pullPings(db) {
  const row = db.prepare(`SELECT v FROM meta WHERE k = 'last_ping_id'`).get();
  let since = Number(row?.v || 0);
  let pulled = 0;
  for (;;) {
    const data = await fetchPings(since, 200);
    const pings = data.pings || [];
    if (!pings.length) break;
    const tx = db.transaction((batch) => {
      for (const p of batch) upsertPing(db, p);
    });
    tx(pings);
    since = pings[pings.length - 1].id;
    pulled += pings.length;
    db.prepare(
      `INSERT INTO meta (k, v) VALUES ('last_ping_id', ?)
       ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
    ).run(String(since));
    if (pings.length < 200) break;
  }
  return pulled;
}

async function pullAlerts(db) {
  const row = db.prepare(`SELECT v FROM meta WHERE k = 'last_alert_id'`).get();
  let since = Number(row?.v || 0);
  let pulled = 0;
  const upsert = db.prepare(
    `INSERT INTO alerts (id, check_id, check_slug, ts, kind, channel, delivered, attempts, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       delivered = excluded.delivered,
       attempts = excluded.attempts,
       error = excluded.error,
       check_slug = COALESCE(excluded.check_slug, alerts.check_slug)`,
  );
  for (;;) {
    const data = await fetchAlerts(since, { limit: 200 });
    const alerts = data.alerts || [];
    if (!alerts.length) break;
    const tx = db.transaction((batch) => {
      for (const a of batch) {
        upsert.run(
          a.id,
          a.check_id ?? null,
          a.check_slug ?? null,
          a.ts,
          a.kind,
          a.channel,
          a.delivered ? 1 : 0,
          a.attempts ?? 0,
          a.error ?? null,
        );
      }
    });
    tx(alerts);
    since = alerts[alerts.length - 1].id;
    pulled += alerts.length;
    db.prepare(
      `INSERT INTO meta (k, v) VALUES ('last_alert_id', ?)
       ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
    ).run(String(since));
    if (alerts.length < 200) break;
  }
  return pulled;
}

async function pullBundles(db) {
  mkdirSync(storageRoot, { recursive: true });
  const data = await listUnpulledBundles(25);
  const bundles = data.bundles || [];
  let ok = 0;
  let failed = 0;
  for (const b of bundles) {
    try {
      const { buf, sha256 } = await downloadBundle(b.run_id);
      const path = await storeBundle({
        ciphertext: buf,
        expectedSha256: sha256 || b.sha256,
        keyPath: ageKeyPath,
        storageRoot,
        host: b.host,
        nonce: b.nonce,
        checkSlug: b.check_slug,
        uploadedAt: b.uploaded_at,
      });
      await deleteRemoteBundle(b.run_id);
      db.prepare(
        `INSERT INTO runs (host, nonce, check_slug, storage_path)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(host, nonce) DO UPDATE SET storage_path = excluded.storage_path`,
      ).run(b.host, b.nonce, b.check_slug || '_unknown', path);
      ok++;
      writeLog('info', 'bundle stored', { run_id: b.run_id, path });
    } catch (err) {
      failed++;
      writeLog('error', `bundle ${b.run_id}: ${err}`);
    }
  }
  return { ok, failed, listed: bundles.length };
}

async function tick() {
  if (!endpoint || !token) {
    writeLog('error', 'HEIMDALL_ENDPOINT and HEIMDALL_COLLECTOR_TOKEN required');
    return;
  }
  const db = getDb();
  const pingCount = await pullPings(db);
  const alertCount = await pullAlerts(db);
  const bundles = await pullBundles(db);
  const relink = relinkStorage(db, storageRoot);
  const analyzed = runAnalyzers(db);
  const flags = reconcile(db);
  db.prepare(
    `INSERT INTO meta (k, v) VALUES ('last_puller_at', ?)
     ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
  ).run(String(Math.floor(Date.now() / 1000)));
  writeLog('info', 'puller tick', {
    pings: pingCount,
    alerts: alertCount,
    bundles,
    relink,
    analyzers: analyzed,
    reconcile: flags,
  });
}

async function main() {
  await tick();
  if (process.argv.includes('--once')) {
    closeDb();
    return;
  }
  writeLog('info', `puller looping every ${intervalMs}ms`);
  setInterval(() => {
    tick().catch((err) => writeLog('error', String(err)));
  }, intervalMs);
}

main().catch((err) => {
  writeLog('error', String(err));
  process.exit(1);
});
