#!/usr/bin/env node
/**
 * Outbound pull loop: checks, pings and alerts into SQLite; encrypted bundles
 * verified, decrypted and stored, then released from the collector.
 */
import 'dotenv/config';
import { setTimeout as sleep } from 'node:timers/promises';
import { runAnalyzers } from './libraries/analyzers.js';
import { collector } from './libraries/collector.js';
import { writeLog } from './libraries/common.js';
import { closeDb, getDb, setMeta } from './libraries/db.js';
import { reconcile } from './libraries/reconcile.js';
import { applyRetention, relinkStorage } from './libraries/storage.js';
import { checkInstance, pullAlerts, pullBundles, pullPings, syncChecks } from './libraries/sync.js';

const intervalMs = Number(process.env.HEIMDALL_PULL_INTERVAL_MS || 300_000);
const storageRoot = process.env.HEIMDALL_STORAGE || '/data/runs';
const keyPath = process.env.HEIMDALL_AGE_KEY_PATH || '/data/age.key';
const retentionDays = Number(process.env.HEIMDALL_RETENTION_DAYS || 0);

let maintainedAt = 0;

/** One pass. A failing step is logged and does not stop the others. */
async function tick() {
  const db = getDb();
  const report = {};
  let failed = 0;
  const step = async (name, fn) => {
    try {
      report[name] = await fn();
    } catch (err) {
      failed++;
      writeLog('error', `${name}: ${err.message || err}`);
    }
  };

  await step('checks', async () => {
    const status = await collector.status();
    if (checkInstance(db, status.instance_id)) writeLog('info', 'collector database changed; cursors reset');
    syncChecks(db, status.checks || []);
    return status.checks?.length ?? 0;
  });
  await step('pings', () => pullPings(db, collector));
  await step('alerts', () => pullAlerts(db, collector));
  await step('bundles', () => pullBundles(db, collector, { storageRoot, keyPath }));
  await step('analyzers', () => runAnalyzers(db));
  await step('flags', () => reconcile(db));

  // Walking the whole tree is only needed at startup and for daily retention.
  if (Date.now() - maintainedAt > 86_400_000) {
    await step('relink', () => relinkStorage(db, storageRoot));
    await step('retention', () => applyRetention(storageRoot, retentionDays));
    maintainedAt = Date.now();
  }

  if (!failed) setMeta(db, 'last_puller_at', Math.floor(Date.now() / 1000));
  writeLog('info', 'puller tick', report);
  return failed;
}

async function main() {
  if (process.argv.includes('--once')) {
    process.exitCode = (await tick()) ? 1 : 0;
    closeDb();
    return;
  }
  writeLog('info', `puller looping every ${intervalMs}ms`);
  for (;;) {
    await tick(); // the next tick waits for this one, so passes never overlap
    await sleep(intervalMs);
  }
}

main().catch((err) => {
  writeLog('error', String(err));
  process.exit(1);
});
