import type { Env } from './env';
import { sha256Hex } from './auth';
import { computeNextDueAt } from './schedule';
import { queueAlert } from './alerts';

function jsonError(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

/** GET /v1/checks — export definitions (for sync-checks / rebuild). */
export async function listChecks(env: Env): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT slug, name, kind, tags, period_s, cron_expr, tz, grace_s,
            alert_on_warn, channels, status, last_ping_at, next_due_at
     FROM checks ORDER BY slug`,
  ).all();
  const checks = (rows.results ?? []).map((r) => ({
    ...r,
    alert_on_warn: Boolean((r as { alert_on_warn: number }).alert_on_warn),
  }));
  return Response.json({ ok: true, checks });
}

/** Idempotent upsert by slug. Returns check id. */
export async function upsertCheck(req: Request, env: Env, slug: string): Promise<Response> {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) return jsonError(400, 'invalid_slug');

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : slug;
  const kind = typeof body.kind === 'string' && body.kind.trim() ? body.kind.trim() : 'job';
  const tags = typeof body.tags === 'string' ? body.tags : Array.isArray(body.tags) ? body.tags.join(',') : '';
  const grace_s = typeof body.grace_s === 'number' ? body.grace_s : 3600;
  const period_s = typeof body.period_s === 'number' ? body.period_s : null;
  const cron_expr = typeof body.cron_expr === 'string' ? body.cron_expr : null;
  const tz = typeof body.tz === 'string' && body.tz ? body.tz : 'UTC';
  const alert_on_warn = body.alert_on_warn ? 1 : 0;
  const channels = typeof body.channels === 'string' ? body.channels : 'default';
  const now = Math.floor(Date.now() / 1000);

  const existing = await env.DB.prepare(`SELECT id FROM checks WHERE slug = ?`)
    .bind(slug)
    .first<{ id: string }>();

  if (existing) {
    await env.DB.prepare(
      `UPDATE checks SET name=?, kind=?, tags=?, period_s=?, cron_expr=?, tz=?, grace_s=?, alert_on_warn=?, channels=?
       WHERE id=?`,
    )
      .bind(name, kind, tags, period_s, cron_expr, tz, grace_s, alert_on_warn, channels, existing.id)
      .run();
    return Response.json({ ok: true, id: existing.id, slug, created: false });
  }

  const id = crypto.randomUUID();
  const nextDue = computeNextDueAt({
    period_s,
    cron_expr,
    grace_s,
    from: now,
  });
  await env.DB.prepare(
    `INSERT INTO checks (
       id, slug, name, kind, tags, period_s, cron_expr, tz, grace_s,
       alert_on_warn, channels, created_at, next_due_at, status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
  )
    .bind(
      id,
      slug,
      name,
      kind,
      tags,
      period_s,
      cron_expr,
      tz,
      grace_s,
      alert_on_warn,
      channels,
      now,
      nextDue,
    )
    .run();

  return Response.json({ ok: true, id, slug, created: true });
}

/** Queue a synthetic alert through configured channels (weekly / manual test). */
export async function testAlert(env: Env): Promise<Response> {
  await queueAlert(env, null, 'synthetic', 'default');
  return Response.json({ ok: true, queued: true });
}

/** Create a host or collector token. Returns the plaintext token once. */
export async function createToken(req: Request, env: Env): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError(400, 'invalid_json');
  }

  const role = body.role;
  if (role !== 'host' && role !== 'collector') return jsonError(400, 'invalid_role');
  const host =
    typeof body.host === 'string' && body.host.trim() ? body.host.trim() : null;
  if (role === 'host' && !host) return jsonError(400, 'host_required');

  const id = crypto.randomUUID();
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  const hash = await sha256Hex(token);
  const now = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO tokens (id, role, host, hash, created_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, role, host, hash, now)
    .run();

  return Response.json({ ok: true, id, role, host, token });
}

/** GET /v1/tokens — list tokens (never returns hash or plaintext). */
export async function listTokens(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const includeRevoked = url.searchParams.get('revoked') === '1';
  const rows = await env.DB.prepare(
    includeRevoked
      ? `SELECT id, role, host, created_at, revoked_at FROM tokens ORDER BY created_at DESC`
      : `SELECT id, role, host, created_at, revoked_at FROM tokens WHERE revoked_at IS NULL ORDER BY created_at DESC`,
  ).all();
  return Response.json({ ok: true, tokens: rows.results ?? [] });
}

/** DELETE /v1/tokens/<id> — soft-revoke (sets revoked_at). */
export async function revokeToken(env: Env, id: string): Promise<Response> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return jsonError(400, 'invalid_id');

  const row = await env.DB.prepare(`SELECT id, revoked_at FROM tokens WHERE id = ?`)
    .bind(id)
    .first<{ id: string; revoked_at: number | null }>();
  if (!row) return jsonError(404, 'not_found');
  if (row.revoked_at != null) {
    return Response.json({ ok: true, id, revoked: false, already: true });
  }

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`UPDATE tokens SET revoked_at = ? WHERE id = ?`).bind(now, id).run();
  return Response.json({ ok: true, id, revoked: true, revoked_at: now });
}
