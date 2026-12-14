/**
 * Analyzers look inside stored bundles and raise flags. Each one is opt-in
 * through check tags. Jobs add files to a bundle by writing into $HEIMDALL_RUN_DIR.
 */
import { readArtifact } from './artifacts.js';

/**
 * @typedef {{ host: string, nonce: string, check_slug: string, storage_path: string, tags: string[] }} RunRow
 * @typedef {{ kind: string, detail: string }} AnalyzerFlag
 */

/** Checks tagged `canary` must include canary.json in every bundle. */
export const canaryAnalyzer = {
  name: 'canary',
  match: (run) => run.tags.includes('canary'),
  run(run) {
    if (readArtifact(run.storage_path, 'canary.json')) return [];
    return [{ kind: 'missing_canary', detail: 'expected canary.json in run bundle' }];
  },
};

const ANALYZERS = [canaryAnalyzer];

export function runAnalyzers(db, { limit = 50, now = Math.floor(Date.now() / 1000) } = {}) {
  const runs = db
    .prepare(
      `SELECT r.host, r.nonce, r.check_slug, r.storage_path, c.tags
       FROM runs r JOIN checks c ON c.slug = r.check_slug
       WHERE r.storage_path IS NOT NULL AND c.tags != ''
       ORDER BY COALESCE(r.finished_at, r.started_at) DESC
       LIMIT ?`,
    )
    .all(limit);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO flags (host, nonce, check_slug, kind, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let created = 0;
  for (const row of runs) {
    const run = { ...row, tags: row.tags.split(',') };
    for (const analyzer of ANALYZERS) {
      if (!analyzer.match(run)) continue;
      for (const flag of analyzer.run(run)) {
        created += insert.run(run.host, run.nonce, run.check_slug, flag.kind, flag.detail, now).changes;
      }
    }
  }
  return { created, scanned: runs.length };
}
