import { existsSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const NONCE_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Walk storageRoot/<host>/<slug>/…/<stamp>-<nonce>/ and set runs.storage_path
 * when a matching run row exists (or create a stub row).
 */
export function relinkStorage(db, storageRoot, { now = Math.floor(Date.now() / 1000) } = {}) {
  if (!storageRoot || !existsSync(storageRoot)) {
    return { scanned: 0, linked: 0 };
  }

  const upsert = db.prepare(
    `INSERT INTO runs (host, nonce, check_slug, storage_path)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(host, nonce) DO UPDATE SET
       storage_path = excluded.storage_path,
       check_slug = COALESCE(NULLIF(runs.check_slug, ''), excluded.check_slug)`,
  );

  let scanned = 0;
  let linked = 0;

  function walk(dir, depth) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;

      const m = NONCE_RE.exec(name);
      if (m && (existsSync(join(full, 'run.log')) || existsSync(join(full, 'manifest.json')))) {
        scanned++;
        // path: storageRoot / host / slug / yyyy / mm / stamp-nonce
        const rel = full.slice(storageRoot.length).replace(/^[/\\]/, '');
        const parts = rel.split(/[/\\]/);
        if (parts.length < 2) continue;
        const host = parts[0];
        const slug = parts[1] || '_unknown';
        const nonce = m[1];
        const info = upsert.run(host, nonce, slug, full);
        if (info.changes) linked++;
        continue;
      }

      if (depth < 8) walk(full, depth + 1);
    }
  }

  walk(storageRoot, 0);
  db.prepare(
    `INSERT INTO meta (k, v) VALUES ('last_relink_at', ?)
     ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
  ).run(String(now));
  return { scanned, linked };
}

/** List leaf run dirs (for tests / restore-drill). */
export function listBundleDirs(storageRoot) {
  const out = [];
  if (!storageRoot || !existsSync(storageRoot)) return out;
  function walk(dir, depth) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      if (NONCE_RE.test(name) && (existsSync(join(full, 'run.log')) || existsSync(join(full, 'manifest.json')))) {
        out.push(full);
        continue;
      }
      if (depth < 8) walk(full, depth + 1);
    }
  }
  walk(storageRoot, 0);
  return out;
}
