/** Read endpoints used by the home dashboard. */
import { selectChecks } from './checks';
import type { Env } from './env';
import { intParam } from './http';

/** GET /v1/status */
export async function getStatus(env: Env): Promise<Response> {
  const last = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'last_cron_at'`).first<{ v: string }>();
  const instance = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'instance_id'`).first<{ v: string }>();
  return Response.json({
    ok: true,
    instance_id: instance?.v ?? null,
    checks: await selectChecks(env),
    last_cron_at: last ? Number(last.v) : null,
  });
}

/** GET /v1/pings?since=<id>&limit= */
export async function listPings(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const rows = await env.DB.prepare(
    `SELECT p.id, c.slug AS check_slug, p.host, p.nonce, p.phase, p.outcome, p.result,
            p.client_ts, p.received_at, p.summary, p.meta, p.version
     FROM pings p
     JOIN checks c ON c.id = p.check_id
     WHERE p.id > ?
     ORDER BY p.id ASC
     LIMIT ?`,
  )
    .bind(intParam(url, 'since', 0), intParam(url, 'limit', 100, 500))
    .all();
  return Response.json({ ok: true, pings: rows.results ?? [] });
}
