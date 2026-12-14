import { createHash } from 'node:crypto';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const cache = new Map();

/**
 * Cache-busting query for files under public/.
 * Uses a short content hash (falls back to mtime) so browsers refetch on change.
 *
 * @param {string} publicRoot absolute path to public/
 * @param {string} urlPath e.g. /css/heimdall.css
 * @returns {string} url with ?v=<hash>
 */
export function assetUrl(publicRoot, urlPath) {
  const pathOnly = String(urlPath || '').split('?')[0];
  if (!pathOnly.startsWith('/')) {
    return urlPath;
  }
  const rel = pathOnly.replace(/^\//, '');
  const file = rel.startsWith('vendor/tabler/')
    ? join(publicRoot, '..', 'node_modules/@tabler/core/dist/css', rel.slice('vendor/tabler/'.length))
    : join(publicRoot, rel);
  // Prevent path escape
  if (rel.split('/').includes('..')) {
    return pathOnly;
  }

  let entry = cache.get(file);
  try {
    const st = statSync(file);
    if (entry && entry.mtimeMs === st.mtimeMs && entry.size === st.size) {
      return `${pathOnly}?v=${entry.v}`;
    }
    let v;
    if (existsSync(file) && st.isFile()) {
      const buf = readFileSync(file);
      v = createHash('sha256').update(buf).digest('hex').slice(0, 10);
    } else {
      v = String(Math.floor(st.mtimeMs));
    }
    entry = { mtimeMs: st.mtimeMs, size: st.size, v };
    cache.set(file, entry);
    return `${pathOnly}?v=${v}`;
  } catch {
    cache.delete(file);
    return `${pathOnly}?v=${Date.now()}`;
  }
}

/** Clear memo (tests). */
export function clearAssetCache() {
  cache.clear();
}
