/** Check definitions: validation and admin handlers. */
import { CHANNEL_NAMES } from './alerts';
import type { Env } from './env';
import { jsonError, readJsonObject } from './http';
import { SLUG_RE } from './ping';
import { computeNextDueAt, nextCronRun } from './schedule';

export interface CheckDef {
  name: string;
  kind: string;
  tags: string;
  period_s: number | null;
  cron_expr: string | null;
  tz: string;
  grace_s: number;
  alert_on_warn: boolean;
  channels: string;
}

const MAX_SECONDS = 5 * 366 * 24 * 3600;
const SCHEDULE_FIELDS = ['period_s', 'cron_expr', 'tz', 'grace_s'] as const;

export function defaultCheck(slug: string): CheckDef {
  return {
    name: slug,
    kind: 'job',
    tags: '',
    period_s: null,
    cron_expr: null,
    tz: 'UTC',
    grace_s: 3600,
    alert_on_warn: false,
    channels: 'default',
  };
}

function isSeconds(v: unknown, min: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= MAX_SECONDS;
}

/**
 * Apply a partial update. Absent fields keep their current value; null clears a
 * schedule. Setting one kind of schedule replaces the other.
 */
export function mergeCheck(
  current: CheckDef,
  patch: Record<string, unknown>,
): { ok: true; def: CheckDef } | { ok: false; error: string } {
  const def: CheckDef = { ...current };
  const fail = (error: string) => ({ ok: false as const, error });

  for (const key of ['name', 'kind'] as const) {
    if (patch[key] === undefined) continue;
    const v = patch[key];
    if (typeof v !== 'string' || !v.trim() || v.length > 200) return fail(`invalid_${key}`);
    def[key] = v.trim();
  }

  if (patch.tags !== undefined) {
    const v = Array.isArray(patch.tags) ? patch.tags.join(',') : patch.tags;
    if (typeof v !== 'string' || v.length > 500) return fail('invalid_tags');
    def.tags = v.split(',').map((t) => t.trim()).filter(Boolean).join(',');
  }

  if (patch.grace_s !== undefined) {
    if (!isSeconds(patch.grace_s, 0)) return fail('invalid_grace_s');
    def.grace_s = patch.grace_s;
  }

  if (patch.period_s !== undefined) {
    if (patch.period_s !== null && !isSeconds(patch.period_s, 1)) return fail('invalid_period_s');
    def.period_s = patch.period_s as number | null;
  }

  if (patch.cron_expr !== undefined) {
    if (patch.cron_expr !== null && typeof patch.cron_expr !== 'string') return fail('invalid_cron_expr');
    def.cron_expr = (patch.cron_expr as string | null)?.trim() || null;
  }

  if (patch.tz !== undefined) {
    if (typeof patch.tz !== 'string') return fail('invalid_tz');
    def.tz = patch.tz.trim() || 'UTC';
  }

  const setsPeriod = patch.period_s != null;
  const setsCron = typeof patch.cron_expr === 'string' && patch.cron_expr.trim() !== '';
  if (setsPeriod && setsCron) return fail('period_s_and_cron_expr_are_exclusive');
  if (setsPeriod) def.cron_expr = null;
  if (setsCron) def.period_s = null;

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: def.tz });
  } catch {
    return fail('invalid_tz');
  }
  if (def.cron_expr) {
    try {
      nextCronRun(def.cron_expr, def.tz, 0);
    } catch {
      return fail('invalid_cron_expr');
    }
  }

  if (patch.alert_on_warn !== undefined) def.alert_on_warn = Boolean(patch.alert_on_warn);

  if (patch.channels !== undefined) {
    if (typeof patch.channels !== 'string') return fail('invalid_channels');
    const list = patch.channels.split(',').map((c) => c.trim()).filter(Boolean);
    const known: readonly string[] = ['default', ...CHANNEL_NAMES];
    if (!list.length || list.some((c) => !known.includes(c))) return fail('invalid_channels');
    def.channels = list.join(',');
  }

  return { ok: true, def };
}

type CheckRecord = Omit<CheckDef, 'alert_on_warn'> & {
  id: string;
  slug: string;
  alert_on_warn: number;
  status: string;
  last_success_at: number | null;
};

const COLUMNS = `id, slug, name, kind, tags, period_s, cron_expr, tz, grace_s, alert_on_warn, channels,
                 status, last_ping_at, last_start_at, last_success_at, next_due_at`;

function findCheck(env: Env, slug: string): Promise<CheckRecord | null> {
  return env.DB.prepare(`SELECT ${COLUMNS} FROM checks WHERE slug = ?`).bind(slug).first<CheckRecord>();
}

/** GET /v1/checks and /v1/status */
export async function selectChecks(env: Env) {
  const rows = await env.DB.prepare(`SELECT ${COLUMNS} FROM checks ORDER BY slug`).all<CheckRecord>();
  return (rows.results ?? []).map(({ id: _id, ...c }) => ({ ...c, alert_on_warn: Boolean(c.alert_on_warn) }));
}

/** PUT /v1/checks/<slug>: create, or update only the fields that are sent. */
export async function upsertCheck(req: Request, env: Env, slug: string): Promise<Response> {
  if (!SLUG_RE.test(slug)) return jsonError(400, 'invalid_slug');
  const patch = await readJsonObject(req);
  if (!patch) return jsonError(400, 'invalid_json');

  const existing = await findCheck(env, slug);
  const current = existing
    ? { ...existing, alert_on_warn: Boolean(existing.alert_on_warn) }
    : defaultCheck(slug);
  const merged = mergeCheck(current, patch);
  if (!merged.ok) return jsonError(400, merged.error);
  const d = merged.def;
  const values = [d.name, d.kind, d.tags, d.period_s, d.cron_expr, d.tz, d.grace_s, d.alert_on_warn ? 1 : 0, d.channels];
  const now = Math.floor(Date.now() / 1000);

  // Measure from the last success, unless that would make the check overdue at once.
  const deadline = () => {
    const fromSuccess = computeNextDueAt({ ...d, from: existing?.last_success_at ?? now });
    return fromSuccess != null && fromSuccess < now ? computeNextDueAt({ ...d, from: now }) : fromSuccess;
  };

  if (existing) {
    const rescheduled = SCHEDULE_FIELDS.some((f) => current[f] !== d[f]);
    await env.DB.prepare(
      `UPDATE checks SET name=?, kind=?, tags=?, period_s=?, cron_expr=?, tz=?, grace_s=?, alert_on_warn=?, channels=?
       WHERE id=?`,
    )
      .bind(...values, existing.id)
      .run();
    if (rescheduled && existing.status !== 'paused') {
      await env.DB.prepare(`UPDATE checks SET next_due_at = ? WHERE id = ?`).bind(deadline(), existing.id).run();
    }
    return Response.json({ ok: true, id: existing.id, slug, created: false });
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO checks (name, kind, tags, period_s, cron_expr, tz, grace_s, alert_on_warn, channels,
       id, slug, created_at, next_due_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
  )
    .bind(...values, id, slug, now, deadline())
    .run();
  return Response.json({ ok: true, id, slug, created: true });
}

/** POST /v1/checks/<slug>/pause: keep recording pings, never alert. */
export async function pauseCheck(env: Env, slug: string): Promise<Response> {
  const check = await findCheck(env, slug);
  if (!check) return jsonError(404, 'unknown_check');
  await env.DB.prepare(
    `UPDATE checks SET status = 'paused', alerted_at = NULL, next_due_at = NULL, last_start_at = NULL WHERE id = ?`,
  )
    .bind(check.id)
    .run();
  return Response.json({ ok: true, slug, status: 'paused' });
}

/** POST /v1/checks/<slug>/resume */
export async function resumeCheck(env: Env, slug: string): Promise<Response> {
  const check = await findCheck(env, slug);
  if (!check) return jsonError(404, 'unknown_check');
  if (check.status !== 'paused') return Response.json({ ok: true, slug, status: check.status });
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`UPDATE checks SET status = 'new', state_at = ?, next_due_at = ? WHERE id = ?`)
    .bind(now * 1_000_000, computeNextDueAt({ ...check, from: now }), check.id)
    .run();
  return Response.json({ ok: true, slug, status: 'new' });
}

/** DELETE /v1/checks/<slug>: remove the check and its history. Buffered bundles stay pullable. */
export async function deleteCheck(env: Env, slug: string): Promise<Response> {
  const check = await findCheck(env, slug);
  if (!check) return jsonError(404, 'unknown_check');
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM pings WHERE check_id = ?`).bind(check.id),
    env.DB.prepare(`DELETE FROM runs WHERE check_id = ?`).bind(check.id),
    env.DB.prepare(`DELETE FROM alerts WHERE check_id = ?`).bind(check.id),
    env.DB.prepare(`UPDATE bundles SET check_id = NULL WHERE check_id = ?`).bind(check.id),
    env.DB.prepare(`DELETE FROM checks WHERE id = ?`).bind(check.id),
  ]);
  return Response.json({ ok: true, slug, deleted: true });
}
