import type { Env } from './env';
import { jsonError } from './http';

export type Role = 'host' | 'collector' | 'admin';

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

export async function sha256Hex(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const dig = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Check the bearer token for a role. The admin secret satisfies every role.
 * For host tokens, `host` is the hostname the token is bound to.
 */
export async function authorize(
  req: Request,
  env: Env,
  role: Role,
): Promise<{ host?: string } | Response> {
  const token = bearer(req);
  if (!token) return jsonError(401, 'unauthorized');
  if (env.ADMIN_TOKEN && safeEqual(token, env.ADMIN_TOKEN)) return {};
  if (role === 'admin') return jsonError(401, 'unauthorized');

  const row = await env.DB.prepare(`SELECT role, host, revoked_at FROM tokens WHERE hash = ?`)
    .bind(await sha256Hex(token))
    .first<{ role: string; host: string | null; revoked_at: number | null }>();

  if (!row || row.revoked_at || row.role !== role) return jsonError(401, 'unauthorized');
  return { host: row.host ?? undefined };
}
