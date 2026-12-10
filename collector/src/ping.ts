import { queueAlert } from './alerts';
import type { Env } from './env';
import { isRateLimited } from './rateLimit';
import { computeNextDueAt } from './schedule';
import type { Outcome, Phase, PingRequest } from './types';

const PHASES = new Set(['start', 'end']);
const OUTCOMES = new Set(['success', 'warn', 'error']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const HOST_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const NONCE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonError(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

/** Normalize client timestamp to unix microseconds. */
export function normalizeClientTs(ts: number): number | null {
  if (!Number.isFinite(ts) || ts <= 0) return null;
  if (ts < 1e12) return Math.trunc(ts * 1e6);
  if (ts < 1e15) return Math.trunc(ts * 1e3);
  if (ts < 1e18) return Math.trunc(ts);
  return null;
}

export function parsePingBody(raw: unknown): { ok: true; body: PingRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_json' };
  const o = raw as Record<string, unknown>;

  if (o.version !== 1) return { ok: false, error: 'unsupported_version' };

  const check = typeof o.check === 'string' ? o.check.trim() : '';
  if (!check || !SLUG_RE.test(check)) return { ok: false, error: 'invalid_check' };

  const host = typeof o.host === 'string' ? o.host.trim() : '';
  if (!host || !HOST_RE.test(host)) return { ok: false, error: 'invalid_host' };

  const nonce = typeof o.nonce === 'string' ? o.nonce.trim() : '';
  if (!nonce || !NONCE_RE.test(nonce)) return { ok: false, error: 'invalid_nonce' };

  const phase = o.phase;
  if (typeof phase !== 'string' || !PHASES.has(phase)) return { ok: false, error: 'invalid_phase' };

  const tsNorm = typeof o.timestamp === 'number' ? normalizeClientTs(o.timestamp) : null;
  if (tsNorm === null) return { ok: false, error: 'invalid_timestamp' };

  let outcome: Outcome | undefined;
  if (o.outcome !== undefined && o.outcome !== null) {
    if (typeof o.outcome !== 'string' || !OUTCOMES.has(o.outcome)) {
      return { ok: false, error: 'invalid_outcome' };
    }
    outcome = o.outcome as Outcome;
  }
  if (phase === 'end' && !outcome) return { ok: false, error: 'outcome_required' };
  if (phase === 'start' && outcome) return { ok: false, error: 'outcome_not_allowed_on_start' };

  let result: number | undefined;
  if (o.result !== undefined && o.result !== null) {
    if (typeof o.result !== 'number' || !Number.isInteger(o.result)) {
      return { ok: false, error: 'invalid_result' };
    }
    result = o.result;
  }

  let summary: string | undefined;
  if (o.summary !== undefined && o.summary !== null) {
    if (typeof o.summary !== 'string') return { ok: false, error: 'invalid_summary' };
    summary = o.summary.slice(0, 500);
  }

  let meta: PingRequest['meta'];
  if (o.meta !== undefined && o.meta !== null) {
    if (typeof o.meta !== 'object' || Array.isArray(o.meta)) {
      return { ok: false, error: 'invalid_meta' };
    }
    meta = o.meta as PingRequest['meta'];
  }

  return {
    ok: true,
    body: {
      version: 1,
      check,
      host,
      nonce,
      phase: phase as Phase,
      timestamp: tsNorm,
      outcome,
      result,
      summary,
      meta,
    },
  };
}

type CheckRow = {
  id: string;
  status: string;
  alert_on_warn: number;
  alerted_at: number | null;
  channels: string;
  period_s: number | null;
  cron_expr: string | null;
  grace_s: number;
};

/**
 * Record a native ping. Check status is boolean-ish per check; (host, nonce) is the run thread.
 * Alerts are queued for cron delivery (not sent inline).
 */
export async function handlePing(
  env: Env,
  body: PingRequest,
  tokenHost?: string,
): Promise<Response> {
  if (tokenHost && tokenHost !== body.host) {
    return jsonError(403, 'host_mismatch');
  }

  const check = await env.DB.prepare(
    `SELECT id, status, alert_on_warn, alerted_at, channels, period_s, cron_expr, grace_s
     FROM checks WHERE slug = ?`,
  )
    .bind(body.check)
    .first<CheckRow>();

  if (!check) return jsonError(404, 'unknown_check');

  const receivedAt = Date.now() * 1000; // us
  const nowSec = Math.floor(receivedAt / 1e6);

  if (await isRateLimited(env, check.id, receivedAt)) {
    return jsonError(429, 'rate_limited');
  }

  const metaJson = body.meta ? JSON.stringify(body.meta) : null;
  const prevStatus = check.status;

  const insert = await env.DB.prepare(
    `INSERT INTO pings (
       check_id, host, nonce, phase, outcome, result,
       client_ts, received_at, summary, meta, version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      check.id,
      body.host,
      body.nonce,
      body.phase,
      body.outcome ?? null,
      body.result ?? null,
      body.timestamp,
      receivedAt,
      body.summary ?? null,
      metaJson,
      body.version,
    )
    .run();

  const pingId = insert.meta.last_row_id;

  if (body.phase === 'start') {
    await env.DB.prepare(
      `INSERT INTO runs (host, nonce, check_id, started_at, received_start_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(host, nonce) DO UPDATE SET
         check_id = excluded.check_id,
         started_at = COALESCE(runs.started_at, excluded.started_at),
         received_start_at = COALESCE(runs.received_start_at, excluded.received_start_at)`,
    )
      .bind(body.host, body.nonce, check.id, body.timestamp, receivedAt)
      .run();

    if (prevStatus !== 'paused') {
      await env.DB.prepare(
        `UPDATE checks SET status = 'started', last_start_at = ?, last_ping_at = ? WHERE id = ?`,
      )
        .bind(nowSec, nowSec, check.id)
        .run();
    }
  } else {
    await env.DB.prepare(
      `INSERT INTO runs (
         host, nonce, check_id, finished_at, received_end_at, outcome, result, summary, meta
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(host, nonce) DO UPDATE SET
         finished_at = excluded.finished_at,
         received_end_at = excluded.received_end_at,
         outcome = excluded.outcome,
         result = excluded.result,
         summary = excluded.summary,
         meta = excluded.meta`,
    )
      .bind(
        body.host,
        body.nonce,
        check.id,
        body.timestamp,
        receivedAt,
        body.outcome ?? null,
        body.result ?? null,
        body.summary ?? null,
        metaJson,
      )
      .run();

    if (prevStatus !== 'paused') {
      await applyEndStatus(env, check, prevStatus, body, nowSec);
    }
  }

  // Offline client spool older than 24h — alert without changing check health.
  if (body.meta && body.meta.spool === 'stale') {
    await queueAlert(env, check.id, 'spool', check.channels);
  }

  return Response.json({
    ok: true,
    id: pingId,
    check: body.check,
    host: body.host,
    nonce: body.nonce,
  });
}

async function applyEndStatus(
  env: Env,
  check: CheckRow,
  prevStatus: string,
  body: PingRequest,
  nowSec: number,
): Promise<void> {
  const down = body.outcome === 'error';
  const nextStatus = down ? 'down' : 'up';
  const nextDue = !down
    ? computeNextDueAt({
        period_s: check.period_s,
        cron_expr: check.cron_expr,
        grace_s: check.grace_s,
        from: nowSec,
      })
    : null;

  if (down) {
    await env.DB.prepare(
      `UPDATE checks SET status = 'down', last_ping_at = ? WHERE id = ?`,
    )
      .bind(nowSec, check.id)
      .run();

    if (prevStatus !== 'down' || check.alerted_at == null) {
      await queueAlert(env, check.id, 'down', check.channels);
      await env.DB.prepare(`UPDATE checks SET alerted_at = ? WHERE id = ?`)
        .bind(nowSec, check.id)
        .run();
    }
  } else {
    const recovering = prevStatus === 'down' || check.alerted_at != null;
    await env.DB.prepare(
      `UPDATE checks SET status = 'up', last_ping_at = ?, next_due_at = ?, alerted_at = NULL WHERE id = ?`,
    )
      .bind(nowSec, nextDue, check.id)
      .run();

    // Recovery even if a /start happened after the down (status may be "started").
    if (recovering) {
      await queueAlert(env, check.id, 'up', check.channels);
    }
    if (body.outcome === 'warn' && check.alert_on_warn) {
      await queueAlert(env, check.id, 'warning', check.channels);
    }
  }
}
