/** Copy collector state into local SQLite and bundles onto disk. */
import { mkdirSync } from 'node:fs';
import { storeBundle } from './bundleStore.js';
import { getMeta, setMeta } from './db.js';
import { writeLog } from './common.js';

const PAGE = 500;
const BUNDLE_PAGE = 200;
/** Undelivered alerts younger than this are fetched again until they settle. */
const ALERT_REFRESH_S = 3 * 24 * 3600;

/** Make the local check table match the collector, including removals. */
export function syncChecks(db, checks, { now = Math.floor(Date.now() / 1000) } = {}) {
  const upsert = db.prepare(
    `INSERT INTO checks (id, slug, name, kind, tags, status, last_ping_at, next_due_at, synced_at)
     VALUES (@slug, @slug, @name, @kind, @tags, @status, @last_ping_at, @next_due_at, @synced_at)
     ON CONFLICT(slug) DO UPDATE SET
       name = excluded.name, kind = excluded.kind, tags = excluded.tags, status = excluded.status,
       last_ping_at = excluded.last_ping_at, next_due_at = excluded.next_due_at,
       synced_at = excluded.synced_at`,
  );
  db.transaction(() => {
    for (const c of checks) {
      upsert.run({
        slug: c.slug,
        name: c.name || c.slug,
        kind: c.kind || 'job',
        tags: c.tags || '',
        status: c.status || 'new',
        last_ping_at: c.last_ping_at ?? null,
        next_due_at: c.next_due_at ?? null,
        synced_at: now,
      });
    }
    const keep = new Set(checks.map((c) => c.slug));
    const remove = db.prepare(`DELETE FROM checks WHERE slug = ?`);
    for (const { slug } of db.prepare(`SELECT slug FROM checks`).all()) {
      if (!keep.has(slug)) remove.run(slug);
    }
  })();
}

/** A rebuilt collector database restarts its ids, so local cursors must reset. */
export function checkInstance(db, instanceId) {
  if (!instanceId) return false;
  const known = getMeta(db, 'collector_instance');
  if (known === instanceId) return false;
  db.transaction(() => {
    if (known !== undefined) {
      db.exec(`DELETE FROM pings; DELETE FROM alerts;
               DELETE FROM meta WHERE k IN ('last_ping_id', 'last_alert_id')`);
    }
    setMeta(db, 'collector_instance', instanceId);
  })();
  return known !== undefined;
}

export async function pullPings(db, api) {
  const insertPing = db.prepare(
    `INSERT INTO pings (id, check_slug, host, nonce, phase, outcome, result,
       client_ts, received_at, summary, meta, version)
     VALUES (@id, @check_slug, @host, @nonce, @phase, @outcome, @result,
       @client_ts, @received_at, @summary, @meta, @version)
     ON CONFLICT(id) DO NOTHING`,
  );
  const upsertRun = db.prepare(
    `INSERT INTO runs (host, nonce, check_slug, started_at, finished_at, outcome, result, summary, meta)
     VALUES (@host, @nonce, @check_slug, @started_at, @finished_at, @outcome, @result, @summary, @meta)
     ON CONFLICT(host, nonce) DO UPDATE SET
       check_slug = excluded.check_slug,
       started_at = COALESCE(runs.started_at, excluded.started_at),
       finished_at = COALESCE(excluded.finished_at, runs.finished_at),
       outcome = COALESCE(excluded.outcome, runs.outcome),
       result = COALESCE(excluded.result, runs.result),
       summary = COALESCE(excluded.summary, runs.summary),
       meta = COALESCE(excluded.meta, runs.meta)`,
  );
  const apply = db.transaction((batch) => {
    for (const p of batch) {
      const end = p.phase === 'end';
      const row = {
        ...p,
        outcome: p.outcome ?? null,
        result: p.result ?? null,
        summary: p.summary ?? null,
        meta: p.meta && typeof p.meta !== 'string' ? JSON.stringify(p.meta) : (p.meta ?? null),
        version: p.version ?? 1,
      };
      insertPing.run(row);
      upsertRun.run({
        ...row,
        started_at: end ? null : p.client_ts,
        finished_at: end ? p.client_ts : null,
        summary: end ? row.summary : null,
        meta: end ? row.meta : null,
      });
    }
    setMeta(db, 'last_ping_id', batch.at(-1).id);
  });

  let pulled = 0;
  for (;;) {
    const { pings = [] } = await api.pings(Number(getMeta(db, 'last_ping_id') || 0), PAGE);
    if (!pings.length) return pulled;
    apply(pings);
    pulled += pings.length;
    if (pings.length < PAGE) return pulled;
  }
}

export async function pullAlerts(db, api, { now = Math.floor(Date.now() / 1000) } = {}) {
  const upsert = db.prepare(
    `INSERT INTO alerts (id, check_id, check_slug, ts, kind, channel, delivered, attempts, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       delivered = excluded.delivered,
       attempts = excluded.attempts,
       error = excluded.error,
       check_slug = COALESCE(excluded.check_slug, alerts.check_slug)`,
  );
  const apply = db.transaction((batch) => {
    for (const a of batch) {
      upsert.run(a.id, a.check_id ?? null, a.check_slug ?? null, a.ts, a.kind, a.channel,
        a.delivered ? 1 : 0, a.attempts ?? 0, a.error ?? null);
    }
  });

  const cursor = Number(getMeta(db, 'last_alert_id') || 0);
  const { oldest } = db
    .prepare(`SELECT MIN(id) AS oldest FROM alerts WHERE delivered = 0 AND ts > ?`)
    .get(now - ALERT_REFRESH_S);
  let since = oldest == null ? cursor : Math.min(cursor, oldest - 1);
  let pulled = 0;
  for (;;) {
    const { alerts = [] } = await api.alerts(since, PAGE);
    if (!alerts.length) return pulled;
    apply(alerts);
    since = alerts.at(-1).id;
    pulled += alerts.length;
    setMeta(db, 'last_alert_id', Math.max(cursor, since));
    if (alerts.length < PAGE) return pulled;
  }
}

/** Download, verify, decrypt and store each bundle; delete it remotely only after that. */
export async function pullBundles(db, api, { storageRoot, keyPath, decrypt }) {
  mkdirSync(storageRoot, { recursive: true });
  const link = db.prepare(
    `INSERT INTO runs (host, nonce, check_slug, storage_path) VALUES (?, ?, ?, ?)
     ON CONFLICT(host, nonce) DO UPDATE SET storage_path = excluded.storage_path`,
  );
  const { bundles = [] } = await api.unpulledBundles(BUNDLE_PAGE);
  let ok = 0;
  let failed = 0;
  for (const b of bundles) {
    try {
      const { buf, sha256 } = await api.downloadBundle(b.run_id);
      const path = await storeBundle({
        ciphertext: buf,
        expectedSha256: sha256 || b.sha256,
        keyPath,
        storageRoot,
        host: b.host,
        nonce: b.nonce,
        checkSlug: b.check_slug,
        uploadedAt: b.uploaded_at,
        decrypt,
      });
      link.run(b.host, b.nonce, b.check_slug || '_unknown', path);
      await api.deleteBundle(b.run_id);
      ok++;
      writeLog('info', 'bundle stored', { run_id: b.run_id, path });
    } catch (err) {
      failed++;
      writeLog('error', `bundle ${b.run_id}: ${err.message || err}`);
    }
  }
  return { ok, failed, listed: bundles.length };
}
