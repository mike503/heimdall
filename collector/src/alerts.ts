import type { Env } from './env';

export type AlertKind = 'down' | 'up' | 'warning' | 'synthetic' | 'collector-lag' | 'spool';

export interface AlertPayload {
  checkName: string;
  slug: string;
  kind: string;
  tags: string;
  state: string;
  reason: string;
  lastSuccessAt?: number | null;
  summary?: string | null;
  runKey?: string | null;
  dashboardUrl?: string;
}

export interface AlertChannel {
  name: string;
  configured(env: Env): boolean;
  send(env: Env, alert: AlertPayload): Promise<void>;
}

function formatAlert(alert: AlertPayload): { title: string; body: string } {
  const title = `[heimdall] ${alert.slug} ${alert.state}`;
  const lines = [
    `check: ${alert.checkName} (${alert.slug})`,
    `kind: ${alert.kind}${alert.tags ? ` tags: ${alert.tags}` : ''}`,
    `state: ${alert.state}`,
    `reason: ${alert.reason}`,
  ];
  if (alert.summary) lines.push(`summary: ${alert.summary}`);
  if (alert.runKey) lines.push(`run: ${alert.runKey}`);
  if (alert.lastSuccessAt) {
    lines.push(`last_success_at: ${new Date(alert.lastSuccessAt * 1000).toISOString()}`);
  }
  if (alert.dashboardUrl) lines.push(`dashboard: ${alert.dashboardUrl}`);
  return { title, body: lines.join('\n') };
}

export const emailChannel: AlertChannel = {
  name: 'email',
  configured(env) {
    return Boolean(env.ALERT_EMAIL_API_KEY && env.ALERT_EMAIL_FROM && env.ALERT_EMAIL_TO);
  },
  async send(env, alert) {
    const { title, body } = formatAlert(alert);
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.ALERT_EMAIL_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: env.ALERT_EMAIL_FROM,
        to: [env.ALERT_EMAIL_TO],
        subject: title,
        text: body,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`email ${res.status}: ${text.slice(0, 200)}`);
    }
  },
};

export const pushChannel: AlertChannel = {
  name: 'push',
  configured(env) {
    return Boolean(env.ALERT_PUSH_URL?.trim());
  },
  async send(env, alert) {
    const { title, body } = formatAlert(alert);
    const res = await fetch(env.ALERT_PUSH_URL!.trim(), {
      method: 'POST',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        Title: title,
        Priority: alert.state === 'down' ? 'high' : 'default',
      },
      body: `${title}\n${body}`,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`push ${res.status}: ${text.slice(0, 200)}`);
    }
  },
};

export const channels: AlertChannel[] = [emailChannel, pushChannel];

export function resolveChannels(channelSpec: string): string[] {
  const raw = (channelSpec || 'default').split(',').map((s) => s.trim()).filter(Boolean);
  const out = new Set<string>();
  for (const c of raw) {
    if (c === 'default') {
      out.add('email');
      out.add('push');
    } else {
      out.add(c);
    }
  }
  return [...out];
}

/** Insert one alert row per channel (undelivered). */
export async function queueAlert(
  env: Env,
  checkId: string | null,
  kind: AlertKind,
  channelSpec: string,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  for (const channel of resolveChannels(channelSpec)) {
    await env.DB.prepare(
      `INSERT INTO alerts (check_id, ts, kind, channel, delivered, attempts) VALUES (?, ?, ?, ?, 0, 0)`,
    )
      .bind(checkId, now, kind, channel)
      .run();
  }
}

/** GET /v1/alerts?since=<id>&delivered=0|1&limit= */
export async function listAlerts(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const since = Number(url.searchParams.get('since') || '0');
  const limit = Math.min(Number(url.searchParams.get('limit') || '100'), 500);
  const deliveredParam = url.searchParams.get('delivered');

  let sql = `SELECT a.id, a.check_id, c.slug AS check_slug, a.ts, a.kind, a.channel,
                    a.delivered, a.attempts, a.error
             FROM alerts a
             LEFT JOIN checks c ON c.id = a.check_id
             WHERE a.id > ?`;
  const binds: (number | string)[] = [Number.isFinite(since) ? since : 0];

  if (deliveredParam === '0' || deliveredParam === '1') {
    sql += ` AND a.delivered = ?`;
    binds.push(Number(deliveredParam));
  }

  sql += ` ORDER BY a.id ASC LIMIT ?`;
  binds.push(limit);

  const rows = await env.DB.prepare(sql)
    .bind(...binds)
    .all();

  return Response.json({ ok: true, alerts: rows.results ?? [] });
}

async function buildPayload(
  env: Env,
  checkId: string | null,
  kind: AlertKind,
  reason: string,
): Promise<AlertPayload | null> {
  if (!checkId) {
    return {
      checkName: 'heimdall',
      slug: 'heimdall',
      kind: 'system',
      tags: '',
      state: kind,
      reason,
      dashboardUrl: env.DASHBOARD_URL,
    };
  }
  const row = await env.DB.prepare(
    `SELECT slug, name, kind, tags, status, last_ping_at FROM checks WHERE id = ?`,
  )
    .bind(checkId)
    .first<{
      slug: string;
      name: string;
      kind: string;
      tags: string;
      status: string;
      last_ping_at: number | null;
    }>();
  if (!row) return null;

  const lastPing = await env.DB.prepare(
    `SELECT summary, host, nonce FROM pings WHERE check_id = ? ORDER BY id DESC LIMIT 1`,
  )
    .bind(checkId)
    .first<{ summary: string | null; host: string; nonce: string }>();

  return {
    checkName: row.name,
    slug: row.slug,
    kind: row.kind,
    tags: row.tags,
    state: row.status,
    reason,
    lastSuccessAt: row.last_ping_at,
    summary: lastPing?.summary ?? null,
    runKey: lastPing ? `${lastPing.host}-${lastPing.nonce}` : null,
    dashboardUrl: env.DASHBOARD_URL,
  };
}

const MAX_ATTEMPTS = 8;

/** Deliver pending alerts with simple attempt backoff (cron). */
export async function dispatchPendingAlerts(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const pending = await env.DB.prepare(
    `SELECT id, check_id, kind, channel, attempts, ts FROM alerts
     WHERE delivered = 0 AND attempts < ?
     ORDER BY id ASC LIMIT 50`,
  )
    .bind(MAX_ATTEMPTS)
    .all<{
      id: number;
      check_id: string | null;
      kind: AlertKind;
      channel: string;
      attempts: number;
      ts: number;
    }>();

  for (const row of pending.results ?? []) {
    if (row.attempts > 0) {
      const waitSec = Math.min(2 ** row.attempts, 60) * 60;
      if (row.ts + waitSec > now) continue;
    }

    const ch = channels.find((c) => c.name === row.channel);
    if (!ch || !ch.configured(env)) {
      await env.DB.prepare(
        `UPDATE alerts SET attempts = attempts + 1, error = ? WHERE id = ?`,
      )
        .bind('channel_not_configured', row.id)
        .run();
      continue;
    }

    const reason =
      row.kind === 'down'
        ? 'check down'
        : row.kind === 'up'
          ? 'recovered'
          : row.kind === 'warning'
            ? 'warning outcome'
            : row.kind === 'spool'
              ? 'client offline spool stale (>24h)'
              : row.kind === 'collector-lag'
                ? 'unpulled bundles lagging (age or buffer)'
                : row.kind;
    const payload = await buildPayload(env, row.check_id, row.kind, reason);
    if (!payload) {
      await env.DB.prepare(`UPDATE alerts SET delivered = 1, error = ? WHERE id = ?`)
        .bind('missing_check', row.id)
        .run();
      continue;
    }

    try {
      await ch.send(env, payload);
      await env.DB.prepare(
        `UPDATE alerts SET delivered = 1, attempts = attempts + 1, error = NULL WHERE id = ?`,
      )
        .bind(row.id)
        .run();
    } catch (err) {
      await env.DB.prepare(
        `UPDATE alerts SET attempts = attempts + 1, error = ? WHERE id = ?`,
      )
        .bind(String(err).slice(0, 500), row.id)
        .run();
    }
  }
}
