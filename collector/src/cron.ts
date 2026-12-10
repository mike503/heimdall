import { dispatchPendingAlerts, queueAlert } from './alerts';
import { checkCollectorLag } from './bundles';
import type { Env } from './env';
import { scheduleOverdue, startOverdue } from './schedule';

const PRUNE_AFTER_S = 90 * 24 * 3600;
const WEEK_S = 7 * 24 * 3600;

/**
 * Every-5-minute cron: overdue scan, alert dispatch, collector-lag, weekly synthetic, prune.
 */
export async function runCron(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);

  await scanOverdue(env, now);
  await checkCollectorLag(env, now);
  await maybeWeeklySynthetic(env, now);
  await dispatchPendingAlerts(env);
  await pruneOld(env, now);

  await env.DB.prepare(
    `INSERT INTO meta (k, v) VALUES ('last_cron_at', ?)
     ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
  )
    .bind(String(now))
    .run();

  const heartbeat = env.HEARTBEAT_URL?.trim();
  if (heartbeat) {
    try {
      await fetch(heartbeat, { method: 'GET', redirect: 'follow' });
    } catch {
      // ignore
    }
  }
}

export async function scanOverdue(env: Env, now: number): Promise<void> {
  const rows = await env.DB.prepare(
    `SELECT id, status, grace_s, last_start_at, next_due_at, alerted_at, channels
     FROM checks
     WHERE status IN ('up', 'new', 'started')`,
  ).all<{
    id: string;
    status: string;
    grace_s: number;
    last_start_at: number | null;
    next_due_at: number | null;
    alerted_at: number | null;
    channels: string;
  }>();

  for (const c of rows.results ?? []) {
    let reason: 'missed' | 'no-finish' | null = null;
    if (c.status === 'started' && startOverdue(c.last_start_at, c.grace_s, now)) {
      reason = 'no-finish';
    } else if (
      (c.status === 'up' || c.status === 'new') &&
      scheduleOverdue(c.next_due_at, now)
    ) {
      reason = 'missed';
    }
    if (!reason) continue;

    await env.DB.prepare(`UPDATE checks SET status = 'down' WHERE id = ?`).bind(c.id).run();

    if (c.alerted_at == null) {
      await queueAlert(env, c.id, 'down', c.channels);
      await env.DB.prepare(`UPDATE checks SET alerted_at = ? WHERE id = ?`).bind(now, c.id).run();
    }
  }
}

/** Queue a synthetic alert about once a week so broken channels are noticed. */
export async function maybeWeeklySynthetic(env: Env, now: number): Promise<void> {
  const row = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'last_synthetic_at'`).first<{
    v: string;
  }>();
  const last = row ? Number(row.v) : 0;
  if (Number.isFinite(last) && last > 0 && now - last < WEEK_S) {
    return;
  }
  await queueAlert(env, null, 'synthetic', 'default');
  await env.DB.prepare(
    `INSERT INTO meta (k, v) VALUES ('last_synthetic_at', ?)
     ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
  )
    .bind(String(now))
    .run();
}

async function pruneOld(env: Env, now: number): Promise<void> {
  const cutoff = now - PRUNE_AFTER_S;
  const cutoffUs = cutoff * 1_000_000;
  await env.DB.prepare(`DELETE FROM pings WHERE received_at < ?`).bind(cutoffUs).run();
  await env.DB.prepare(`DELETE FROM alerts WHERE ts < ? AND delivered = 1`).bind(cutoff).run();
}
