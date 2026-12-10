import { queueAlert } from './alerts';
import type { Env } from './env';

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024; // 25 MiB
const BUFFER_CAP_BYTES = 2 * 1024 * 1024 * 1024; // ~2 GiB
const LAG_AGE_S = 24 * 3600;
const LAG_SIZE_RATIO = 0.5;

const RUN_ID_RE =
  /^([a-z0-9][a-z0-9._-]*)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function jsonError(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

function maxBytes(env: Env): number {
  const n = Number(env.BUNDLE_MAX_BYTES || DEFAULT_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_BYTES;
}

export function parseRunId(runId: string): { host: string; nonce: string } | null {
  const m = RUN_ID_RE.exec(runId);
  if (!m) return null;
  return { host: m[1], nonce: m[2].toLowerCase() };
}

function r2Key(host: string, nonce: string): string {
  return `bundles/${host}/${nonce}.age`;
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const dig = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** PUT /v1/bundles/<run_id> — host uploads age-encrypted ciphertext. */
export async function putBundle(
  req: Request,
  env: Env,
  runId: string,
  tokenHost?: string,
): Promise<Response> {
  const parsed = parseRunId(runId);
  if (!parsed) return jsonError(400, 'invalid_run_id');
  if (tokenHost && tokenHost !== parsed.host) {
    return jsonError(403, 'host_mismatch');
  }

  const lenHdr = req.headers.get('content-length');
  const max = maxBytes(env);
  if (lenHdr && Number(lenHdr) > max) {
    return jsonError(413, 'bundle_too_large');
  }

  const body = await req.arrayBuffer();
  if (body.byteLength === 0) return jsonError(400, 'empty_body');
  if (body.byteLength > max) return jsonError(413, 'bundle_too_large');

  const claimed = (req.headers.get('x-content-sha256') || req.headers.get('content-sha256') || '')
    .trim()
    .toLowerCase();
  const digest = await sha256Hex(body);
  if (claimed && claimed !== digest) {
    return jsonError(400, 'sha256_mismatch');
  }

  const checkSlug = (req.headers.get('x-heimdall-check') || '').trim();
  let checkId: string | null = null;
  if (checkSlug) {
    const row = await env.DB.prepare(`SELECT id FROM checks WHERE slug = ?`)
      .bind(checkSlug)
      .first<{ id: string }>();
    checkId = row?.id ?? null;
  }

  const usage = await env.DB.prepare(
    `SELECT COALESCE(SUM(size), 0) AS total FROM bundles WHERE pulled_at IS NULL`,
  ).first<{ total: number }>();
  const total = Number(usage?.total ?? 0);
  if (total + body.byteLength > BUFFER_CAP_BYTES) {
    return jsonError(507, 'buffer_full');
  }

  const key = r2Key(parsed.host, parsed.nonce);
  await env.BUNDLES.put(key, body, {
    httpMetadata: { contentType: 'application/octet-stream' },
    customMetadata: {
      sha256: digest,
      host: parsed.host,
      nonce: parsed.nonce,
      check: checkSlug || '',
    },
  });

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO bundles (run_id, host, nonce, check_id, r2_key, size, sha256, uploaded_at, pulled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT(run_id) DO UPDATE SET
       check_id = COALESCE(excluded.check_id, bundles.check_id),
       r2_key = excluded.r2_key,
       size = excluded.size,
       sha256 = excluded.sha256,
       uploaded_at = excluded.uploaded_at,
       pulled_at = NULL`,
  )
    .bind(runId, parsed.host, parsed.nonce, checkId, key, body.byteLength, digest, now)
    .run();

  await env.DB.prepare(
    `UPDATE runs SET bundle_key = ?, bundle_size = ?, bundle_uploaded_at = ?, bundle_pulled_at = NULL
     WHERE host = ? AND nonce = ?`,
  )
    .bind(key, body.byteLength, now, parsed.host, parsed.nonce)
    .run();

  return Response.json({
    ok: true,
    run_id: runId,
    size: body.byteLength,
    sha256: digest,
  });
}

/** GET /v1/bundles?unpulled=1 */
export async function listBundles(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const unpulled = url.searchParams.get('unpulled') === '1';
  const limit = Math.min(Number(url.searchParams.get('limit') || '50'), 200);

  const rows = unpulled
    ? await env.DB.prepare(
        `SELECT b.run_id, b.host, b.nonce, b.size, b.sha256, b.uploaded_at, c.slug AS check_slug
         FROM bundles b
         LEFT JOIN checks c ON c.id = b.check_id
         WHERE b.pulled_at IS NULL
         ORDER BY b.uploaded_at ASC
         LIMIT ?`,
      )
        .bind(limit)
        .all()
    : await env.DB.prepare(
        `SELECT b.run_id, b.host, b.nonce, b.size, b.sha256, b.uploaded_at, b.pulled_at, c.slug AS check_slug
         FROM bundles b
         LEFT JOIN checks c ON c.id = b.check_id
         ORDER BY b.uploaded_at DESC
         LIMIT ?`,
      )
        .bind(limit)
        .all();

  return Response.json({ ok: true, bundles: rows.results ?? [] });
}

/** GET /v1/bundles/<run_id> — stream ciphertext from R2. */
export async function getBundle(env: Env, runId: string): Promise<Response> {
  const row = await env.DB.prepare(
    `SELECT r2_key, sha256, size, host, nonce FROM bundles WHERE run_id = ?`,
  )
    .bind(runId)
    .first<{ r2_key: string; sha256: string; size: number; host: string; nonce: string }>();
  if (!row) return jsonError(404, 'not_found');

  const obj = await env.BUNDLES.get(row.r2_key);
  if (!obj) return jsonError(404, 'missing_object');

  return new Response(obj.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(row.size),
      'x-content-sha256': row.sha256,
      'x-heimdall-host': row.host,
      'x-heimdall-nonce': row.nonce,
    },
  });
}

/** DELETE /v1/bundles/<run_id> — after verified local store. */
export async function deleteBundle(env: Env, runId: string): Promise<Response> {
  const row = await env.DB.prepare(`SELECT r2_key, host, nonce FROM bundles WHERE run_id = ?`)
    .bind(runId)
    .first<{ r2_key: string; host: string; nonce: string }>();
  if (!row) return jsonError(404, 'not_found');

  await env.BUNDLES.delete(row.r2_key);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`UPDATE bundles SET pulled_at = ? WHERE run_id = ?`).bind(now, runId).run();
  await env.DB.prepare(
    `UPDATE runs SET bundle_pulled_at = ? WHERE host = ? AND nonce = ?`,
  )
    .bind(now, row.host, row.nonce)
    .run();

  return Response.json({ ok: true, run_id: runId, deleted: true });
}

/** Cron: alert when unpulled buffer is stale or over half capacity. */
export async function checkCollectorLag(env: Env, now: number): Promise<void> {
  const stats = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes, MIN(uploaded_at) AS oldest
     FROM bundles WHERE pulled_at IS NULL`,
  ).first<{ n: number; bytes: number; oldest: number | null }>();

  const n = Number(stats?.n ?? 0);
  const bytes = Number(stats?.bytes ?? 0);
  const oldest = stats?.oldest == null ? null : Number(stats.oldest);

  const overSize = bytes >= BUFFER_CAP_BYTES * LAG_SIZE_RATIO;
  const overAge = oldest != null && now - oldest >= LAG_AGE_S;
  const lagging = n > 0 && (overSize || overAge);

  const flag = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'collector_lag_alerted'`).first<{
    v: string;
  }>();

  if (lagging) {
    if (!flag) {
      const reason = overAge ? 'oldest_unpulled_gt_24h' : 'buffer_over_half';
      await queueAlert(env, null, 'collector-lag', 'default');
      await env.DB.prepare(
        `INSERT INTO meta (k, v) VALUES ('collector_lag_alerted', ?)
         ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      )
        .bind(JSON.stringify({ at: now, reason, n, bytes, oldest }))
        .run();
    }
  } else if (flag) {
    await env.DB.prepare(`DELETE FROM meta WHERE k = 'collector_lag_alerted'`).run();
  }
}
