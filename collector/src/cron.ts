import { alertStatements, dispatchPendingAlerts, queueAlert } from './alerts';
import { checkCollectorLag } from './bundles';
import type { Env } from './env';

const PRUNE_AFTER_S = 90 * 24 * 3600;
const PULLED_BUNDLE_ROWS_S = 30 * 24 * 3600;
const WEEK_S = 7 * 24 * 3600;

/**
 * Every-5-minute cron. Each step is isolated so one failure cannot stop alerting.
 * last_cron_at and the heartbeat are only updated after a fully clean pass, so an
 * external watchdog notices a half-working collector.
 */
export async function runCron(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  let failed = 0;
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      failed++;
      console.error(`cron ${name}: ${err}`);
    }
  };

  await step('overdue', () => scanOverdue(env, now));
  await step('collector-lag', () => checkCollectorLag(env, now));
  await step('synthetic', () => maybeWeeklySynthetic(env, now));
  await step('dispatch', () => dispatchPendingAlerts(env));
  await step('prune', () => pruneOld(env, now));
  if (failed) return;

  await setMeta(env, 'last_cron_at', now);

  const heartbeat = env.HEARTBEAT_URL?.trim();
  if (heartbeat) {
    try {
      await fetch(heartbeat, { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      console.error(`heartbeat: ${err}`);
    }
  }
}

async function setMeta(env: Env, key: string, value: number): Promise<void> {
  await env.DB.prepare(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`)
    .bind(key, String(value))
    .run();
}

type OverdueRow = {
  id: string;
  status: string;
  alerted_at: number | null;
  channels: string;
  last_success_at: number | null;
};

export async function scanOverdue(env: Env, now: number): Promise<void> {
  const rows = await env.DB.prepare(
    `SELECT id, status, alerted_at, channels, last_success_at
     FROM checks
     WHERE (status IN ('up', 'new') AND next_due_at < ?1)
        OR (status = 'started' AND last_start_at + grace_s < ?1)`,
  )
    .bind(now)
    .all<OverdueRow>();

  for (const c of rows.results ?? []) {
    // Guard on the status we read, in case a ping landed in between.
    const update = await env.DB.prepare(
      `UPDATE checks SET status = 'down', alerted_at = COALESCE(alerted_at, ?) WHERE id = ? AND status = ?`,
    )
      .bind(now, c.id, c.status)
      .run();
    if (!update.meta.changes || c.alerted_at != null) continue;

    await env.DB.batch(
      alertStatements(env, {
        checkId: c.id,
        kind: 'down',
        channels: c.channels,
        state: 'down',
        reason: c.status === 'started' ? 'run started but did not finish in time' : 'expected run did not happen',
        lastSuccessAt: c.last_success_at,
      }),
    );
  }
}

/** Queue a synthetic alert about once a week so broken channels are noticed. */
export async function maybeWeeklySynthetic(env: Env, now: number): Promise<void> {
  const row = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'last_synthetic_at'`).first<{ v: string }>();
  const last = row ? Number(row.v) : 0;
  if (Number.isFinite(last) && last > 0 && now - last < WEEK_S) return;
  await queueAlert(env, syntheticAlert('weekly channel test'));
  await setMeta(env, 'last_synthetic_at', now);
}

export function syntheticAlert(reason: string) {
  return { checkId: null, kind: 'synthetic' as const, channels: 'default', state: 'test', reason };
}

/** Keep D1 bounded. Unpulled bundles are never pruned. */
export async function pruneOld(env: Env, now: number): Promise<void> {
  const cutoff = now - PRUNE_AFTER_S;
  const cutoffUs = cutoff * 1_000_000;
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM pings WHERE received_at < ?`).bind(cutoffUs),
    env.DB.prepare(`DELETE FROM runs WHERE COALESCE(received_end_at, received_start_at) < ?`).bind(cutoffUs),
    env.DB.prepare(`DELETE FROM alerts WHERE ts < ?`).bind(cutoff),
    env.DB.prepare(`DELETE FROM bundles WHERE pulled_at < ?`).bind(now - PULLED_BUNDLE_ROWS_S),
  ]);
}
