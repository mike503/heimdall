/** Fetch live check status from the Cloudflare collector (phase-1 visibility; full puller is phase 3). */

export async function fetchWorkerStatus({
  endpoint = process.env.HEIMDALL_ENDPOINT,
  token = process.env.HEIMDALL_COLLECTOR_TOKEN || process.env.HEIMDALL_TOKEN,
} = {}) {
  if (!endpoint || !token) {
    return { ok: false, error: 'HEIMDALL_ENDPOINT and collector/admin token required', checks: [], last_cron_at: null };
  }
  const base = endpoint.replace(/\/$/, '');
  const res = await fetch(`${base}/v1/status`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const text = await res.text();
    return {
      ok: false,
      error: `HTTP ${res.status}: ${text.slice(0, 200)}`,
      checks: [],
      last_cron_at: null,
    };
  }
  const data = await res.json();
  return {
    ok: true,
    checks: data.checks || [],
    last_cron_at: data.last_cron_at ?? null,
    error: null,
  };
}
