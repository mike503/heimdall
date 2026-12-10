import {
  createToken,
  listChecks,
  listTokens,
  revokeToken,
  testAlert,
  upsertCheck,
} from './admin';
import { listAlerts } from './alerts';
import { requireAdmin, requireRole } from './auth';
import { deleteBundle, getBundle, listBundles, putBundle } from './bundles';
import { runCron } from './cron';
import type { Env } from './env';
import { handlePing, parsePingBody } from './ping';

async function handleV1(req: Request, env: Env, path: string): Promise<Response> {
  if (path === '/v1/status' && req.method === 'GET') {
    const auth = await requireRole(req, env, 'collector');
    if (auth instanceof Response) return auth;

    const last = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'last_cron_at'`).first<{
      v: string;
    }>();
    const checks = await env.DB.prepare(
      `SELECT slug, name, kind, tags, status, last_ping_at, last_start_at, next_due_at FROM checks ORDER BY slug`,
    ).all();

    return Response.json({
      ok: true,
      checks: checks.results ?? [],
      last_cron_at: last ? Number(last.v) : null,
    });
  }

  if (path === '/v1/pings' && req.method === 'GET') {
    const auth = await requireRole(req, env, 'collector');
    if (auth instanceof Response) return auth;

    const url = new URL(req.url);
    const since = Number(url.searchParams.get('since') || '0');
    const limit = Math.min(Number(url.searchParams.get('limit') || '100'), 500);
    const rows = await env.DB.prepare(
      `SELECT p.id, c.slug AS check_slug, p.host, p.nonce, p.phase, p.outcome, p.result,
              p.client_ts, p.received_at, p.summary, p.meta, p.version
       FROM pings p
       JOIN checks c ON c.id = p.check_id
       WHERE p.id > ?
       ORDER BY p.id ASC
       LIMIT ?`,
    )
      .bind(Number.isFinite(since) ? since : 0, limit)
      .all();

    return Response.json({ ok: true, pings: rows.results ?? [] });
  }

  if (path === '/v1/tokens' && req.method === 'POST') {
    const denied = await requireAdmin(req, env);
    if (denied) return denied;
    return createToken(req, env);
  }

  if (path === '/v1/tokens' && req.method === 'GET') {
    const denied = await requireAdmin(req, env);
    if (denied) return denied;
    return listTokens(req, env);
  }

  const tokenMatch = /^\/v1\/tokens\/([^/]+)$/.exec(path);
  if (tokenMatch && req.method === 'DELETE') {
    const denied = await requireAdmin(req, env);
    if (denied) return denied;
    return revokeToken(env, decodeURIComponent(tokenMatch[1]));
  }

  if (path === '/v1/checks' && req.method === 'GET') {
    const auth = await requireRole(req, env, 'collector');
    if (auth instanceof Response) return auth;
    return listChecks(env);
  }

  const checkMatch = /^\/v1\/checks\/([^/]+)$/.exec(path);
  if (checkMatch && req.method === 'PUT') {
    const denied = await requireAdmin(req, env);
    if (denied) return denied;
    return upsertCheck(req, env, decodeURIComponent(checkMatch[1]));
  }

  if (path === '/v1/test-alert' && req.method === 'POST') {
    const denied = await requireAdmin(req, env);
    if (denied) return denied;
    return testAlert(env);
  }

  if (path === '/v1/alerts' && req.method === 'GET') {
    const auth = await requireRole(req, env, 'collector');
    if (auth instanceof Response) return auth;
    return listAlerts(req, env);
  }

  const bundleMatch = /^\/v1\/bundles\/([^/]+)$/.exec(path);
  if (path === '/v1/bundles' && req.method === 'GET') {
    const auth = await requireRole(req, env, 'collector');
    if (auth instanceof Response) return auth;
    return listBundles(req, env);
  }
  if (bundleMatch) {
    const runId = decodeURIComponent(bundleMatch[1]);
    if (req.method === 'PUT') {
      const auth = await requireRole(req, env, 'host');
      if (auth instanceof Response) return auth;
      return putBundle(req, env, runId, auth.host);
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      const auth = await requireRole(req, env, 'collector');
      if (auth instanceof Response) return auth;
      return req.method === 'GET' ? getBundle(env, runId) : deleteBundle(env, runId);
    }
    return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
  }

  return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
}

export default {
  async fetch(req: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/' && req.method === 'GET') {
      return new Response('heimdall', {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }

    if (url.pathname === '/ping') {
      if (req.method !== 'POST') {
        return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
      }
      const auth = await requireRole(req, env, 'host');
      if (auth instanceof Response) return auth;

      let raw: unknown;
      try {
        raw = await req.json();
      } catch {
        return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
      }
      const parsed = parsePingBody(raw);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, { status: 400 });
      }
      return handlePing(env, parsed.body, auth.host);
    }

    if (url.pathname.startsWith('/v1/')) {
      return handleV1(req, env, url.pathname);
    }

    return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    await runCron(env);
  },
} satisfies ExportedHandler<Env>;
