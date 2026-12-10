/** HTTP helpers for the Cloudflare collector pull/admin API. */

export function collectorConfig({
  endpoint = process.env.HEIMDALL_ENDPOINT,
  token = process.env.HEIMDALL_COLLECTOR_TOKEN || process.env.HEIMDALL_TOKEN,
} = {}) {
  if (!endpoint || !token) {
    throw new Error('HEIMDALL_ENDPOINT and HEIMDALL_COLLECTOR_TOKEN required');
  }
  return { base: endpoint.replace(/\/$/, ''), token };
}

async function collectorFetch(path, { method = 'GET', headers = {}, body } = {}) {
  const { base, token } = collectorConfig();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...headers,
    },
    body,
  });
  return res;
}

export async function fetchPings(since = 0, limit = 200) {
  const res = await collectorFetch(`/v1/pings?since=${since}&limit=${limit}`);
  if (!res.ok) {
    throw new Error(`pings HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}

export async function listUnpulledBundles(limit = 50) {
  const res = await collectorFetch(`/v1/bundles?unpulled=1&limit=${limit}`);
  if (!res.ok) {
    throw new Error(`bundles list HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}

export async function downloadBundle(runId) {
  const res = await collectorFetch(`/v1/bundles/${encodeURIComponent(runId)}`);
  if (!res.ok) {
    throw new Error(`bundle GET HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const sha256 = (res.headers.get('x-content-sha256') || '').toLowerCase();
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, sha256, host: res.headers.get('x-heimdall-host'), nonce: res.headers.get('x-heimdall-nonce') };
}

export async function deleteRemoteBundle(runId) {
  const res = await collectorFetch(`/v1/bundles/${encodeURIComponent(runId)}`, { method: 'DELETE' });
  if (!res.ok) {
    throw new Error(`bundle DELETE HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}

export async function fetchAlerts(since = 0, { limit = 200, delivered } = {}) {
  const params = new URLSearchParams({
    since: String(since),
    limit: String(limit),
  });
  if (delivered === 0 || delivered === 1 || delivered === '0' || delivered === '1') {
    params.set('delivered', String(delivered));
  }
  const res = await collectorFetch(`/v1/alerts?${params}`);
  if (!res.ok) {
    throw new Error(`alerts HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}
