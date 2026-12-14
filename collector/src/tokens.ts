/** Host / collector token admin handlers. */
import { sha256Hex } from './auth';
import type { Env } from './env';
import { jsonError, readJsonObject } from './http';

/** POST /v1/tokens: returns the plaintext token once. */
export async function createToken(req: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(req);
  if (!body) return jsonError(400, 'invalid_json');

  const role = body.role;
  if (role !== 'host' && role !== 'collector') return jsonError(400, 'invalid_role');
  const host = typeof body.host === 'string' && body.host.trim() ? body.host.trim() : null;
  if (role === 'host' && !host) return jsonError(400, 'host_required');

  const id = crypto.randomUUID();
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  await env.DB.prepare(`INSERT INTO tokens (id, role, host, hash, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(id, role, host, await sha256Hex(token), Math.floor(Date.now() / 1000))
    .run();

  return Response.json({ ok: true, id, role, host, token });
}

/** GET /v1/tokens: never returns hash or plaintext. */
export async function listTokens(req: Request, env: Env): Promise<Response> {
  const includeRevoked = new URL(req.url).searchParams.get('revoked') === '1';
  const rows = await env.DB.prepare(
    `SELECT id, role, host, created_at, revoked_at FROM tokens
     ${includeRevoked ? '' : 'WHERE revoked_at IS NULL'} ORDER BY created_at DESC`,
  ).all();
  return Response.json({ ok: true, tokens: rows.results ?? [] });
}

/** DELETE /v1/tokens/<id>: soft revoke. */
export async function revokeToken(env: Env, id: string): Promise<Response> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return jsonError(400, 'invalid_id');

  const row = await env.DB.prepare(`SELECT revoked_at FROM tokens WHERE id = ?`)
    .bind(id)
    .first<{ revoked_at: number | null }>();
  if (!row) return jsonError(404, 'not_found');
  if (row.revoked_at != null) return Response.json({ ok: true, id, revoked: false, already: true });

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`UPDATE tokens SET revoked_at = ? WHERE id = ?`).bind(now, id).run();
  return Response.json({ ok: true, id, revoked: true, revoked_at: now });
}
