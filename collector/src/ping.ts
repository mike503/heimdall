import { alertStatements } from './alerts';
import type { Env } from './env';
import { jsonError } from './http';
import { isRateLimited } from './rateLimit';
import { computeNextDueAt } from './schedule';
import type { CheckStatus, Outcome, Phase, PingRequest } from './types';

const PHASES = new Set(['start', 'end']);
const OUTCOMES = new Set(['success', 'warn', 'error']);
export const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const HOST_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const NONCE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_META_BYTES = 8 * 1024;
/** A ping received this long after it was made is treated as delayed (spooled). */
const DELAYED_AFTER_S = 300;
const SPOOL_ALERT_EVERY_S = 24 * 3600;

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

  const nonce = typeof o.nonce === 'string' ? o.nonce.trim().toLowerCase() : '';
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
    if (typeof o.meta !== 'object' || Array.isArray(o.meta)) return { ok: false, error: 'invalid_meta' };
    if (JSON.stringify(o.meta).length > MAX_META_BYTES) return { ok: false, error: 'meta_too_large' };
    meta = o.meta as PingRequest['meta'];
  }

  return {
    ok: true,
    body: { version: 1, check, host, nonce, phase: phase as Phase, timestamp: tsNorm, outcome, result, summary, meta },
  };
}

type CheckRow = {
  id: string;
  status: CheckStatus;
  alert_on_warn: number;
  alerted_at: number | null;
  channels: string;
  period_s: number | null;
  cron_expr: string | null;
  tz: string;
  grace_s: number;
  state_at: number | null;
  last_success_at: number | null;
};

/**
 * Record a ping and apply it to the check.
 *
 * - Idempotent on (host, nonce, phase), so client retries are harmless.
 * - A ping older than the one that set the current status never changes it.
 * - A `start` for a run that already ended is history only.
 * Alerts are queued for cron delivery (not sent inline).
 */
export async function handlePing(env: Env, body: PingRequest, tokenHost?: string): Promise<Response> {
  if (tokenHost && tokenHost !== body.host) return jsonError(403, 'host_mismatch');

  const check = await env.DB.prepare(
    `SELECT id, status, alert_on_warn, alerted_at, channels, period_s, cron_expr, tz, grace_s,
            state_at, last_success_at
     FROM checks WHERE slug = ?`,
  )
    .bind(body.check)
    .first<CheckRow>();
  if (!check) return jsonError(404, 'unknown_check');

  const receivedAt = Date.now() * 1000; // us
  const reply = (id: number | null, duplicate = false) =>
    Response.json({
      ok: true,
      id,
      check: body.check,
      host: body.host,
      nonce: body.nonce,
      ...(duplicate ? { duplicate } : {}),
    });

  const findDuplicate = () =>
    env.DB.prepare(`SELECT id FROM pings WHERE host = ? AND nonce = ? AND phase = ?`)
      .bind(body.host, body.nonce, body.phase)
      .first<{ id: number }>();

  const existing = await findDuplicate();
  if (existing) return reply(existing.id, true);

  if (await isRateLimited(env, check.id, body.host, receivedAt)) {
    return jsonError(429, 'rate_limited');
  }

  const metaJson = body.meta ? JSON.stringify(body.meta) : null;
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO pings (
         check_id, host, nonce, phase, outcome, result,
         client_ts, received_at, summary, meta, version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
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
    ),
  ];

  if (check.status !== 'paused') {
    statements.push(...(await stateChanges(env, check, body, receivedAt)));
  } else {
    statements.push(env.DB.prepare(`UPDATE checks SET last_ping_at = ? WHERE id = ?`).bind(seconds(receivedAt), check.id));
  }
  statements.push(runUpsert(env, check.id, body, receivedAt, metaJson));

  let results: D1Result[];
  try {
    results = await env.DB.batch(statements); // one transaction
  } catch (err) {
    // A concurrent retry of the same ping may have won the unique index.
    const raced = await findDuplicate();
    if (raced) return reply(raced.id, true);
    throw err;
  }
  return reply(Number(results[0].meta.last_row_id));
}

function seconds(us: number): number {
  return Math.floor(us / 1e6);
}

function runUpsert(
  env: Env,
  checkId: string,
  body: PingRequest,
  receivedAt: number,
  meta: string | null,
): D1PreparedStatement {
  const start = body.phase === 'start';
  return env.DB.prepare(
    `INSERT INTO runs (
       host, nonce, check_id, started_at, received_start_at,
       finished_at, received_end_at, outcome, result, summary, meta
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(host, nonce) DO UPDATE SET
       check_id = excluded.check_id,
       started_at = COALESCE(runs.started_at, excluded.started_at),
       received_start_at = COALESCE(runs.received_start_at, excluded.received_start_at),
       finished_at = COALESCE(excluded.finished_at, runs.finished_at),
       received_end_at = COALESCE(excluded.received_end_at, runs.received_end_at),
       outcome = COALESCE(excluded.outcome, runs.outcome),
       result = COALESCE(excluded.result, runs.result),
       summary = COALESCE(excluded.summary, runs.summary),
       meta = COALESCE(excluded.meta, runs.meta)`,
  ).bind(
    body.host,
    body.nonce,
    checkId,
    start ? body.timestamp : null,
    start ? receivedAt : null,
    start ? null : body.timestamp,
    start ? null : receivedAt,
    body.outcome ?? null,
    body.result ?? null,
    start ? null : (body.summary ?? null),
    start ? null : meta,
  );
}

async function stateChanges(
  env: Env,
  check: CheckRow,
  body: PingRequest,
  receivedAt: number,
): Promise<D1PreparedStatement[]> {
  const nowSec = seconds(receivedAt);
  // Never trust a client clock that is ahead of ours.
  const eventAt = Math.min(body.timestamp, receivedAt);
  const fresh = check.state_at == null || eventAt >= check.state_at;
  // Timers run from arrival time, unless the ping was clearly delayed.
  const baseSec = nowSec - seconds(eventAt) > DELAYED_AFTER_S ? seconds(eventAt) : nowSec;
  const out: D1PreparedStatement[] = [
    env.DB.prepare(`UPDATE checks SET last_ping_at = ? WHERE id = ?`).bind(nowSec, check.id),
  ];
  const alert = (kind: 'down' | 'up' | 'warning', state: string, reason: string, lastSuccessAt = check.last_success_at) =>
    alertStatements(env, {
      checkId: check.id,
      kind,
      channels: check.channels,
      state,
      reason,
      summary: body.summary,
      runKey: `${body.host}-${body.nonce}`,
      lastSuccessAt,
    });

  if (body.meta?.spool === 'stale') {
    const recent = await env.DB.prepare(`SELECT 1 AS x FROM alerts WHERE check_id = ? AND kind = 'spool' AND ts > ?`)
      .bind(check.id, nowSec - SPOOL_ALERT_EVERY_S)
      .first();
    if (!recent) {
      out.push(
        ...alertStatements(env, {
          checkId: check.id,
          kind: 'spool',
          channels: check.channels,
          state: 'spool-stale',
          reason: `client offline spool stale (>24h) on ${body.host}`,
        }),
      );
    }
  }

  if (!fresh) return out;

  if (body.phase === 'start') {
    const ended = await env.DB.prepare(`SELECT 1 AS x FROM runs WHERE host = ? AND nonce = ? AND finished_at IS NOT NULL`)
      .bind(body.host, body.nonce)
      .first();
    if (ended) return out;
    // While a run is already pending, keep its timer: a job that restarts and
    // dies forever must still trip the no-finish deadline.
    out.push(
      env.DB.prepare(
        `UPDATE checks SET
           last_start_at = CASE WHEN status = 'started' AND last_start_at IS NOT NULL THEN last_start_at ELSE ? END,
           status = 'started', state_at = ?
         WHERE id = ?`,
      ).bind(baseSec, eventAt, check.id),
    );
    return out;
  }

  if (body.outcome === 'error') {
    const firstFailure = check.status !== 'down' || check.alerted_at == null;
    out.push(
      env.DB.prepare(`UPDATE checks SET status = 'down', state_at = ?, alerted_at = COALESCE(alerted_at, ?) WHERE id = ?`)
        .bind(eventAt, nowSec, check.id),
    );
    if (firstFailure) out.push(...alert('down', 'down', 'run reported an error'));
    return out;
  }

  const nextDue = computeNextDueAt({ ...check, from: baseSec });
  if (check.status === 'down' && nextDue != null && nextDue < nowSec) {
    // A late-delivered success from a window that has already been missed.
    out.push(env.DB.prepare(`UPDATE checks SET last_success_at = ? WHERE id = ?`).bind(baseSec, check.id));
    return out;
  }
  const recovering = check.status === 'down' || check.alerted_at != null;
  out.push(
    env.DB.prepare(
      `UPDATE checks SET status = 'up', state_at = ?, next_due_at = ?, last_success_at = ?, alerted_at = NULL
       WHERE id = ?`,
    ).bind(eventAt, nextDue, baseSec, check.id),
  );
  if (recovering) out.push(...alert('up', 'recovered', 'run succeeded', baseSec));
  if (body.outcome === 'warn' && check.alert_on_warn) {
    out.push(...alert('warning', 'warning', 'run finished with warnings', baseSec));
  }
  return out;
}
