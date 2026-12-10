/**
 * Generic reconciliation flags (phase 4).
 * - detail_missing: end success/warn with no storage_path after grace
 * - orphan_bundle: storage_path with no matching end ping
 * - outcome_mismatch: manifest/result non-zero while ping outcome was success
 */

const DETAIL_GRACE_S = Number(process.env.HEIMDALL_DETAIL_GRACE_S || 3600);

export function reconcile(db, { now = Math.floor(Date.now() / 1000) } = {}) {
  const insert = db.prepare(
    `INSERT INTO flags (host, nonce, check_slug, kind, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  // Avoid duplicate open flags of the same kind for the same run.
  const exists = db.prepare(
    `SELECT 1 FROM flags WHERE host = ? AND nonce = ? AND kind = ? LIMIT 1`,
  );

  let created = 0;

  const successNoBundle = db
    .prepare(
      `SELECT host, nonce, check_slug, finished_at, outcome, storage_path
       FROM runs
       WHERE outcome IN ('success', 'warn')
         AND (storage_path IS NULL OR storage_path = '')
         AND finished_at IS NOT NULL
         AND finished_at < ?`,
    )
    .all((now - DETAIL_GRACE_S) * 1_000_000);

  for (const r of successNoBundle) {
    if (exists.get(r.host, r.nonce, 'detail_missing')) continue;
    insert.run(
      r.host,
      r.nonce,
      r.check_slug,
      'detail_missing',
      `no bundle within ${DETAIL_GRACE_S}s of successful end`,
      now,
    );
    created++;
  }

  const orphans = db
    .prepare(
      `SELECT host, nonce, check_slug, storage_path, outcome
       FROM runs
       WHERE storage_path IS NOT NULL AND storage_path != ''
         AND (outcome IS NULL OR outcome = '')`,
    )
    .all();

  for (const r of orphans) {
    if (exists.get(r.host, r.nonce, 'orphan_bundle')) continue;
    insert.run(
      r.host,
      r.nonce,
      r.check_slug,
      'orphan_bundle',
      `bundle at ${r.storage_path} without end ping outcome`,
      now,
    );
    created++;
  }

  const mismatches = db
    .prepare(
      `SELECT host, nonce, check_slug, outcome, result, storage_path
       FROM runs
       WHERE outcome = 'success'
         AND result IS NOT NULL
         AND result != 0
         AND storage_path IS NOT NULL`,
    )
    .all();

  for (const r of mismatches) {
    if (exists.get(r.host, r.nonce, 'outcome_mismatch')) continue;
    insert.run(
      r.host,
      r.nonce,
      r.check_slug,
      'outcome_mismatch',
      `ping outcome=success but result=${r.result}`,
      now,
    );
    created++;
  }

  db.prepare(
    `INSERT INTO meta (k, v) VALUES ('last_reconcile_at', ?)
     ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
  ).run(String(now));

  return { created, scanned: successNoBundle.length + orphans.length + mismatches.length };
}

/** Build a simple digest object for the last `hours`. */
export function buildDigest(db, { hours = 24, now = Math.floor(Date.now() / 1000) } = {}) {
  const since = now - hours * 3600;
  const sinceUs = since * 1_000_000;
  const checks = db.prepare(`SELECT slug, status, last_ping_at FROM checks ORDER BY slug`).all();
  const downs = checks.filter((c) => c.status === 'down');
  const recentEnds = db
    .prepare(
      `SELECT host, nonce, check_slug, outcome, result, summary, finished_at
       FROM runs WHERE finished_at IS NOT NULL AND finished_at >= ? ORDER BY finished_at DESC LIMIT 100`,
    )
    .all(sinceUs);
  const flags = db
    .prepare(
      `SELECT host, nonce, check_slug, kind, detail, created_at
       FROM flags WHERE created_at >= ? ORDER BY id DESC LIMIT 100`,
    )
    .all(since);
  let alerts = [];
  try {
    alerts = db
      .prepare(
        `SELECT id, check_slug, ts, kind, channel, delivered, attempts, error
         FROM alerts WHERE ts >= ? ORDER BY id DESC LIMIT 100`,
      )
      .all(since);
  } catch {
    // alerts table may be missing on very old DBs until reopen/migrate
  }
  const alertFails = alerts.filter((a) => !a.delivered || a.error);
  return {
    generated_at: now,
    hours,
    checks_total: checks.length,
    checks_down: downs.map((c) => c.slug),
    runs: recentEnds,
    flags,
    alerts,
    alerts_failed: alertFails.length,
  };
}
