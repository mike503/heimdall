import type { Env } from './env';

export type TokenRole = 'host' | 'collector' | 'admin';

export function bearer(req: Request): string | null {
  const h = req.headers.get('authorization');
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

/** Constant-time-ish string compare for secret tokens. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

export async function sha256Hex(s: string): Promise<string> {
  const data = new TextEncoder().encode(s);
  const dig = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function requireAdmin(req: Request, env: Env): Promise<Response | null> {
  const token = bearer(req);
  if (!token || !env.ADMIN_TOKEN || !safeEqual(token, env.ADMIN_TOKEN)) {
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  return null;
}

export async function requireRole(
  req: Request,
  env: Env,
  role: 'host' | 'collector',
): Promise<{ host?: string } | Response> {
  const token = bearer(req);
  if (!token) {
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }

  // Admin may call host/collector routes (ops / early bootstrap).
  if (env.ADMIN_TOKEN && safeEqual(token, env.ADMIN_TOKEN)) {
    return {};
  }

  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT role, host, revoked_at FROM tokens WHERE hash = ?`,
  )
    .bind(hash)
    .first<{ role: string; host: string | null; revoked_at: number | null }>();

  if (!row || row.revoked_at || row.role !== role) {
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  return { host: row.host ?? undefined };
}
