/** Admin calls against the Cloudflare collector (checks / tokens / test-alert). */

function adminConfig() {
  const endpoint = process.env.HEIMDALL_ENDPOINT;
  const token =
    process.env.HEIMDALL_ADMIN_TOKEN ||
    process.env.HEIMDALL_COLLECTOR_TOKEN ||
    process.env.HEIMDALL_TOKEN;
  if (!endpoint || !token) {
    throw new Error('HEIMDALL_ENDPOINT and HEIMDALL_ADMIN_TOKEN (or collector token) required');
  }
  return { base: endpoint.replace(/\/$/, ''), token };
}

async function adminFetch(path, { method = 'GET', body } = {}) {
  const { base, token } = adminConfig();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { ok: false, error: text.slice(0, 200) };
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function upsertCheck(slug, fields) {
  return adminFetch(`/v1/checks/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    body: fields,
  });
}

export async function createToken({ role, host }) {
  return adminFetch('/v1/tokens', {
    method: 'POST',
    body: { role, host: host || null },
  });
}

export async function listTokens({ revoked = false } = {}) {
  const q = revoked ? '?revoked=1' : '';
  return adminFetch(`/v1/tokens${q}`);
}

export async function revokeToken(id) {
  return adminFetch(`/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function testAlert() {
  return adminFetch('/v1/test-alert', { method: 'POST' });
}

export async function fetchStatus() {
  return adminFetch('/v1/status');
}
