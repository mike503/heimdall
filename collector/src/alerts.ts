import type { Env } from './env';
import { intParam } from './http';

export type AlertKind = 'down' | 'up' | 'warning' | 'synthetic' | 'collector-lag' | 'spool';

export const CHANNEL_NAMES = ['email', 'push'] as const;

/** With the backoff below this keeps retrying for about two days. */
export const MAX_ATTEMPTS = 54;
const SEND_TIMEOUT_MS = 10_000;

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

async function post(label: string, url: string, init: RequestInit): Promise<void> {
  const res = await fetch(url, { ...init, method: 'POST', signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${label} ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export const emailChannel: AlertChannel = {
  name: 'email',
  configured(env) {
    return Boolean(env.ALERT_EMAIL_API_KEY && env.ALERT_EMAIL_FROM && env.ALERT_EMAIL_TO);
  },
  async send(env, alert) {
    const { title, body } = formatAlert(alert);
    await post('email', 'https://api.resend.com/emails', {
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
  },
};

export const pushChannel: AlertChannel = {
  name: 'push',
  configured(env) {
    return Boolean(env.ALERT_PUSH_URL?.trim());
  },
  async send(env, alert) {
    const { title, body } = formatAlert(alert);
    await post('push', env.ALERT_PUSH_URL!.trim(), {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        Title: title,
        Priority: alert.state === 'down' ? 'high' : 'default',
      },
      body: `${title}\n${body}`,
    });
  },
};

export const channels: AlertChannel[] = [emailChannel, pushChannel];

export function resolveChannels(channelSpec: string): string[] {
  const raw = (channelSpec || 'default').split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set(raw.flatMap((c) => (c === 'default' ? [...CHANNEL_NAMES] : [c])))];
}

/** What happened, captured when the alert is queued so later changes cannot rewrite it. */
export interface AlertEvent {
  checkId: string | null;
  kind: AlertKind;
  channels: string;
  state: string;
  reason: string;
  summary?: string | null;
  runKey?: string | null;
  lastSuccessAt?: number | null;
}

/** One insert per channel, ready to run or to include in a D1 batch. */
export function alertStatements(env: Env, ev: AlertEvent): D1PreparedStatement[] {
  const now = Math.floor(Date.now() / 1000);
  return resolveChannels(ev.channels).map((channel) =>
    env.DB.prepare(
      `INSERT INTO alerts
         (check_id, ts, kind, channel, delivered, attempts, next_attempt_at,
          state, reason, summary, run_key, last_success_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      ev.checkId,
      now,
      ev.kind,
      channel,
      now,
      ev.state,
      ev.reason,
      ev.summary ?? null,
      ev.runKey ?? null,
      ev.lastSuccessAt ?? null,
    ),
  );
}

export async function queueAlert(env: Env, ev: AlertEvent): Promise<void> {
  await env.DB.batch(alertStatements(env, ev));
}

/** GET /v1/alerts?since=<id>&delivered=0|1&limit= */
export async function listAlerts(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const since = intParam(url, 'since', 0);
  const limit = intParam(url, 'limit', 100, 500);
  const delivered = url.searchParams.get('delivered');

  let sql = `SELECT a.id, a.check_id, c.slug AS check_slug, a.ts, a.kind, a.channel,
                    a.delivered, a.attempts, a.error, a.state, a.reason
             FROM alerts a
             LEFT JOIN checks c ON c.id = a.check_id
             WHERE a.id > ?`;
  const binds: number[] = [since];
  if (delivered === '0' || delivered === '1') {
    sql += ` AND a.delivered = ?`;
    binds.push(Number(delivered));
  }
  sql += ` ORDER BY a.id ASC LIMIT ?`;
  binds.push(limit);

  const rows = await env.DB.prepare(sql).bind(...binds).all();
  return Response.json({ ok: true, alerts: rows.results ?? [] });
}

/** Seconds to wait before retrying after `attempts` failures: 2m, 4m, … then hourly. */
export function backoffSeconds(attempts: number): number {
  return Math.min(2 ** Math.min(attempts, 6), 60) * 60;
}

type PendingAlert = {
  id: number;
  check_id: string | null;
  kind: AlertKind;
  channel: string;
  attempts: number;
  state: string | null;
  reason: string | null;
  summary: string | null;
  run_key: string | null;
  last_success_at: number | null;
  slug: string | null;
  name: string | null;
  check_kind: string | null;
  tags: string | null;
};

/** Deliver due alerts (cron). */
export async function dispatchPendingAlerts(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const pending = await env.DB.prepare(
    `SELECT a.id, a.check_id, a.kind, a.channel, a.attempts, a.state, a.reason, a.summary,
            a.run_key, a.last_success_at, c.slug, c.name, c.kind AS check_kind, c.tags
     FROM alerts a
     LEFT JOIN checks c ON c.id = a.check_id
     WHERE a.delivered = 0 AND a.attempts < ? AND a.next_attempt_at <= ?
     ORDER BY a.next_attempt_at, a.id
     LIMIT 50`,
  )
    .bind(MAX_ATTEMPTS, now)
    .all<PendingAlert>();

  for (const row of pending.results ?? []) {
    const ch = channels.find((c) => c.name === row.channel);
    let error: string | null = null;
    if (!ch || !ch.configured(env)) {
      error = 'channel_not_configured';
    } else {
      try {
        await ch.send(env, {
          checkName: row.name ?? 'heimdall',
          slug: row.slug ?? 'heimdall',
          kind: row.check_kind ?? 'system',
          tags: row.tags ?? '',
          state: row.state ?? row.kind,
          reason: row.reason ?? row.kind,
          summary: row.summary,
          runKey: row.run_key,
          lastSuccessAt: row.last_success_at,
          dashboardUrl: env.DASHBOARD_URL,
        });
      } catch (err) {
        error = String(err).slice(0, 500);
      }
    }

    await env.DB.prepare(
      `UPDATE alerts SET delivered = ?, attempts = attempts + 1, error = ?, next_attempt_at = ? WHERE id = ?`,
    )
      .bind(error ? 0 : 1, error, error ? now + backoffSeconds(row.attempts + 1) : now, row.id)
      .run();
  }
}
