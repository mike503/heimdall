/** Maintenance over the stored run tree: storageRoot/<host>/<check>/<yyyy>/<mm>/<stamp>-<nonce>/ */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const RUN_DIR_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const MAX_DEPTH = 8;

/** Call visit({ dir, host, slug, nonce }) for every stored run directory. */
export function walkRunDirs(storageRoot, visit) {
  if (!storageRoot || !existsSync(storageRoot)) return;
  function walk(dir, depth) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue; // symlinks are not followed
      const full = join(dir, entry.name);
      const m = RUN_DIR_RE.exec(entry.name);
      if (m) {
        const [host, slug] = relative(storageRoot, full).split(sep);
        if (slug) visit({ dir: full, host, slug, nonce: m[1] });
      } else if (depth < MAX_DEPTH) {
        walk(full, depth + 1);
      }
    }
  }
  walk(storageRoot, 0);
}

/** Point runs.storage_path at bundles on disk (used after a database rebuild). */
export function relinkStorage(db, storageRoot) {
  const upsert = db.prepare(
    `INSERT INTO runs (host, nonce, check_slug, storage_path) VALUES (?, ?, ?, ?)
     ON CONFLICT(host, nonce) DO UPDATE SET storage_path = excluded.storage_path`,
  );
  let linked = 0;
  walkRunDirs(storageRoot, ({ dir, host, slug, nonce }) => {
    linked += upsert.run(host, nonce, slug, dir).changes;
  });
  return { linked };
}

/**
 * Drop logs and artifacts older than `days`, keeping manifest.json.
 * Does nothing when days is 0 or unset.
 */
export function applyRetention(storageRoot, days, { now = Date.now() } = {}) {
  if (!(days > 0)) return { trimmed: 0 };
  const cutoff = now - days * 86_400_000;
  let trimmed = 0;
  walkRunDirs(storageRoot, ({ dir }) => {
    if (statSync(dir).mtimeMs >= cutoff) return;
    const extra = readdirSync(dir).filter((name) => name !== 'manifest.json');
    for (const name of extra) rmSync(join(dir, name), { recursive: true, force: true });
    if (extra.length) trimmed++;
  });
  return { trimmed };
}
