/** The only HTTP client for the Cloudflare collector (read, pull and admin). */

const TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export class CollectorError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/**
 * Reads use the collector token (or the admin token); changes need the admin token.
 */
export function collectorConfig(env = process.env) {
  return {
    base: (env.HEIMDALL_ENDPOINT || '').replace(/\/$/, ''),
    readToken: env.HEIMDALL_COLLECTOR_TOKEN || env.HEIMDALL_ADMIN_TOKEN || '',
    adminToken: env.HEIMDALL_ADMIN_TOKEN || '',
  };
}

async function send(path, { method = 'GET', body, admin = false, timeoutMs = TIMEOUT_MS } = {}) {
  const { base, readToken, adminToken } = collectorConfig();
  const token = admin ? adminToken : readToken;
  if (!base || !token) {
    const name = admin ? 'HEIMDALL_ADMIN_TOKEN' : 'HEIMDALL_COLLECTOR_TOKEN';
    throw new CollectorError(`HEIMDALL_ENDPOINT and ${name} are required`, 503);
  }
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new CollectorError(`collector unreachable: ${err.cause?.message || err.message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text.slice(0, 200);
    try {
      detail = JSON.parse(text).error || detail;
    } catch {
      /* not JSON */
    }
    throw new CollectorError(`${method} ${path.split('?')[0]}: HTTP ${res.status} ${detail}`, res.status);
  }
  return res;
}

const json = async (path, options) => (await send(path, options)).json();
const id = encodeURIComponent;

export const collector = {
  status: () => json('/v1/status'),
  pings: (since, limit) => json(`/v1/pings?since=${since}&limit=${limit}`),
  alerts: (since, limit) => json(`/v1/alerts?since=${since}&limit=${limit}`),
  unpulledBundles: (limit) => json(`/v1/bundles?unpulled=1&limit=${limit}`),
  async downloadBundle(runId) {
    const res = await send(`/v1/bundles/${id(runId)}`, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    return {
      buf: Buffer.from(await res.arrayBuffer()),
      sha256: (res.headers.get('x-content-sha256') || '').toLowerCase(),
    };
  },
  deleteBundle: (runId) => json(`/v1/bundles/${id(runId)}`, { method: 'DELETE' }),

  upsertCheck: (slug, fields) => json(`/v1/checks/${id(slug)}`, { method: 'PUT', body: fields, admin: true }),
  deleteCheck: (slug) => json(`/v1/checks/${id(slug)}`, { method: 'DELETE', admin: true }),
  pauseCheck: (slug) => json(`/v1/checks/${id(slug)}/pause`, { method: 'POST', admin: true }),
  resumeCheck: (slug) => json(`/v1/checks/${id(slug)}/resume`, { method: 'POST', admin: true }),
  listTokens: () => json('/v1/tokens?revoked=1', { admin: true }),
  createToken: ({ role, host }) => json('/v1/tokens', { method: 'POST', body: { role, host: host || null }, admin: true }),
  revokeToken: (tokenId) => json(`/v1/tokens/${id(tokenId)}`, { method: 'DELETE', admin: true }),
  testAlert: () => json('/v1/test-alert', { method: 'POST', admin: true }),
};
