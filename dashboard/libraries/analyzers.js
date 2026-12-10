/**
 * Analyzer plug-in runner. Built-in analyzers live here; drop-in modules can be
 * required from analyzers/*.js later. Each analyzer returns zero or more flags.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * @typedef {{ host: string, nonce: string, check_slug: string, storage_path?: string|null, outcome?: string|null, result?: number|null, meta?: string|null }} RunRow
 * @typedef {{ kind: string, detail: string }} AnalyzerFlag
 * @typedef {(run: RunRow, ctx: { readArtifact: (name: string) => string|null }) => AnalyzerFlag[]} Analyzer
 */

/** Sample: flag missing canary.json on checks tagged/kind backup when a bundle exists. */
export const backupCanaryAnalyzer = {
  name: 'backup-canary',
  match(run) {
    const tags = String(run.meta || '');
    return run.check_slug?.includes('backup') || tags.includes('backup') || run.check_slug === 'nightly-backup';
  },
  /** @type {Analyzer} */
  run(run, ctx) {
    if (!run.storage_path) return [];
    const canary = ctx.readArtifact('canary.json');
    if (canary == null) {
      return [{ kind: 'missing_canary', detail: 'expected canary.json in run bundle' }];
    }
    return [];
  },
};

const builtins = [backupCanaryAnalyzer];

function readArtifact(storagePath, name) {
  if (!storagePath) return null;
  const p = join(storagePath, name);
  if (!existsSync(p)) return null;
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

/** Run analyzers on recent bundled runs; insert flags (deduped by host/nonce/kind). */
export function runAnalyzers(db, { limit = 50 } = {}) {
  const runs = db
    .prepare(
      `SELECT host, nonce, check_slug, storage_path, outcome, result, meta
       FROM runs
       WHERE storage_path IS NOT NULL AND storage_path != ''
       ORDER BY COALESCE(finished_at, started_at) DESC
       LIMIT ?`,
    )
    .all(limit);

  const exists = db.prepare(
    `SELECT 1 FROM flags WHERE host = ? AND nonce = ? AND kind = ? LIMIT 1`,
  );
  const insert = db.prepare(
    `INSERT OR IGNORE INTO flags (host, nonce, check_slug, kind, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const now = Math.floor(Date.now() / 1000);
  let created = 0;

  for (const run of runs) {
    const ctx = {
      readArtifact: (name) => readArtifact(run.storage_path, name),
    };
    for (const a of builtins) {
      if (a.match && !a.match(run)) continue;
      const flags = a.run(run, ctx) || [];
      for (const f of flags) {
        if (exists.get(run.host, run.nonce, f.kind)) continue;
        insert.run(run.host, run.nonce, run.check_slug, f.kind, f.detail, now);
        created++;
      }
    }
  }
  return { created, scanned: runs.length };
}
