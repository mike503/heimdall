import { listAlerts, queueAlert } from './alerts';
import { authorize, type Role } from './auth';
import { deleteBundle, getBundle, listBundles, putBundle } from './bundles';
import { deleteCheck, pauseCheck, resumeCheck, selectChecks, upsertCheck } from './checks';
import { runCron, syntheticAlert } from './cron';
import type { Env } from './env';
import { getStatus, listPings } from './history';
import { jsonError, readJsonObject } from './http';
import { handlePing, parsePingBody } from './ping';
import { createToken, listTokens, revokeToken } from './tokens';

type Ctx = { req: Request; env: Env; param: string; host?: string };
type Route = [method: string, path: RegExp, role: Role, handler: (c: Ctx) => Promise<Response>];

const ROUTES: Route[] = [
  ['POST', /^\/ping$/, 'host', ping],
  ['GET', /^\/v1\/status$/, 'collector', ({ env }) => getStatus(env)],
  ['GET', /^\/v1\/pings$/, 'collector', ({ req, env }) => listPings(req, env)],
  ['GET', /^\/v1\/alerts$/, 'collector', ({ req, env }) => listAlerts(req, env)],
  ['GET', /^\/v1\/checks$/, 'collector', async ({ env }) => Response.json({ ok: true, checks: await selectChecks(env) })],
  ['PUT', /^\/v1\/checks\/([^/]+)$/, 'admin', ({ req, env, param }) => upsertCheck(req, env, param)],
  ['DELETE', /^\/v1\/checks\/([^/]+)$/, 'admin', ({ env, param }) => deleteCheck(env, param)],
  ['POST', /^\/v1\/checks\/([^/]+)\/pause$/, 'admin', ({ env, param }) => pauseCheck(env, param)],
  ['POST', /^\/v1\/checks\/([^/]+)\/resume$/, 'admin', ({ env, param }) => resumeCheck(env, param)],
  ['GET', /^\/v1\/tokens$/, 'admin', ({ req, env }) => listTokens(req, env)],
  ['POST', /^\/v1\/tokens$/, 'admin', ({ req, env }) => createToken(req, env)],
  ['DELETE', /^\/v1\/tokens\/([^/]+)$/, 'admin', ({ env, param }) => revokeToken(env, param)],
  ['POST', /^\/v1\/test-alert$/, 'admin', testAlert],
  ['GET', /^\/v1\/bundles$/, 'collector', ({ req, env }) => listBundles(req, env)],
  ['PUT', /^\/v1\/bundles\/([^/]+)$/, 'host', ({ req, env, param, host }) => putBundle(req, env, param, host)],
  ['GET', /^\/v1\/bundles\/([^/]+)$/, 'collector', ({ env, param }) => getBundle(env, param)],
  ['DELETE', /^\/v1\/bundles\/([^/]+)$/, 'collector', ({ env, param }) => deleteBundle(env, param)],
];

async function ping({ req, env, host }: Ctx): Promise<Response> {
  const raw = await readJsonObject(req);
  if (!raw) return jsonError(400, 'invalid_json');
  const parsed = parsePingBody(raw);
  if (!parsed.ok) return jsonError(400, parsed.error);
  return handlePing(env, parsed.body, host);
}

async function testAlert({ env }: Ctx): Promise<Response> {
  await queueAlert(env, syntheticAlert('manual channel test'));
  return Response.json({ ok: true, queued: true });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);

    if (pathname === '/' && req.method === 'GET') {
      return new Response('heimdall', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }

    let pathExists = false;
    for (const [method, path, role, handler] of ROUTES) {
      const match = path.exec(pathname);
      if (!match) continue;
      pathExists = true;
      if (method !== req.method) continue;

      const auth = await authorize(req, env, role);
      if (auth instanceof Response) return auth;

      let param = '';
      try {
        param = decodeURIComponent(match[1] ?? '');
      } catch {
        return jsonError(400, 'invalid_path');
      }
      return handler({ req, env, param, host: auth.host });
    }

    return pathExists ? jsonError(405, 'method_not_allowed') : jsonError(404, 'not_found');
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runCron(env);
  },
} satisfies ExportedHandler<Env>;
