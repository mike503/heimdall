/**
 * Reconciliation flags:
 * - detail_missing: a run finished without a bundle, although this host has sent
 *   bundles for this check before
 * - orphan_bundle: a bundle with no end ping
 * - outcome_mismatch: ping said success but the exit code was non-zero
 * Flags clear themselves when the missing data arrives.
 */
import { getMeta } from './db.js';

/** Only recent runs are examined, so each pass stays cheap. */
const WINDOW_S = 7 * 24 * 3600;
const STALE_AFTER_S = 3600;

export function reconcile(db, { now = Math.floor(Date.now() / 1000) } = {}) {
  const grace = Number(process.env.HEIMDALL_DETAIL_GRACE_S || 3600);
  const olderThan = (now - grace) * 1_000_000;
  const since = (now - WINDOW_S) * 1_000_000;

  db.exec(`
    DELETE FROM flags WHERE kind = 'detail_missing' AND EXISTS (
      SELECT 1 FROM runs r WHERE r.host = flags.host AND r.nonce = flags.nonce AND r.storage_path IS NOT NULL);
    DELETE FROM flags WHERE kind = 'orphan_bundle' AND EXISTS (
      SELECT 1 FROM runs r WHERE r.host = flags.host AND r.nonce = flags.nonce AND r.outcome IS NOT NULL);
  `);

  const missing = db
    .prepare(
      `INSERT OR IGNORE INTO flags (host, nonce, check_slug, kind, detail, created_at)
       SELECT host, nonce, check_slug, 'detail_missing', @detail, @now
       FROM runs r
       WHERE r.finished_at >= @since AND r.finished_at < @olderThan
         AND r.outcome IN ('success', 'warn') AND r.storage_path IS NULL
         AND EXISTS (SELECT 1 FROM runs p
                     WHERE p.check_slug = r.check_slug AND p.host = r.host
                       AND p.storage_path IS NOT NULL AND p.finished_at < r.finished_at)`,
    )
    .run({ now, since, olderThan, detail: `no bundle within ${grace}s of the run finishing` });

  const orphans = db
    .prepare(
      `INSERT OR IGNORE INTO flags (host, nonce, check_slug, kind, detail, created_at)
       SELECT host, nonce, check_slug, 'orphan_bundle', 'bundle without an end ping', @now
       FROM runs
       WHERE storage_path IS NOT NULL AND outcome IS NULL AND COALESCE(started_at, 0) < @olderThan`,
    )
    .run({ now, olderThan });

  const mismatches = db
    .prepare(
      `INSERT OR IGNORE INTO flags (host, nonce, check_slug, kind, detail, created_at)
       SELECT host, nonce, check_slug, 'outcome_mismatch', 'ping outcome=success but result=' || result, @now
       FROM runs
       WHERE finished_at >= @since AND outcome = 'success' AND result IS NOT NULL AND result != 0`,
    )
    .run({ now, since });

  return { created: missing.changes + orphans.changes + mismatches.changes };
}

/** Digest of the last `hours`. */
export function buildDigest(db, { hours = 24, now = Math.floor(Date.now() / 1000) } = {}) {
  const since = now - hours * 3600;
  const checks = db.prepare(`SELECT slug, status FROM checks ORDER BY slug`).all();
  const runs = db
    .prepare(
      `SELECT host, nonce, check_slug, outcome, result, summary, finished_at
       FROM runs WHERE finished_at >= ? ORDER BY finished_at DESC LIMIT 100`,
    )
    .all(since * 1_000_000);
  const flags = db
    .prepare(
      `SELECT host, nonce, check_slug, kind, detail, created_at
       FROM flags WHERE created_at >= ? ORDER BY id DESC LIMIT 100`,
    )
    .all(since);
  const alerts = db
    .prepare(
      `SELECT id, check_slug, ts, kind, channel, delivered, attempts, error
       FROM alerts WHERE ts >= ? ORDER BY id DESC LIMIT 100`,
    )
    .all(since);
  const lastSync = Number(getMeta(db, 'last_puller_at') || 0);
  return {
    generated_at: now,
    hours,
    last_sync_at: lastSync || null,
    stale: now - lastSync > STALE_AFTER_S,
    checks_total: checks.length,
    checks_down: checks.filter((c) => c.status === 'down').map((c) => c.slug),
    runs,
    flags,
    alerts,
    alerts_failed: alerts.filter((a) => !a.delivered && a.error).length,
  };
}
