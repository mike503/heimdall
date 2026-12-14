/** Deadline helpers. All times are unix seconds. */
import { Cron } from 'croner';

/**
 * A short job on a host whose clock runs slightly ahead can report just before
 * its own scheduled minute; do not then expect a second run for that minute.
 */
const CLOCK_SLACK_S = 60;

export interface ScheduleInput {
  period_s: number | null;
  cron_expr: string | null;
  tz?: string | null;
  grace_s: number;
  /** Reference time, usually the last success. */
  from: number;
}

/** Next expected run after `from` per a 5-field cron expression. Throws if invalid. */
export function nextCronRun(expr: string, tz: string, from: number): number | null {
  if (expr.trim().split(/\s+/).length !== 5) throw new Error('cron_expr needs 5 fields');
  const next = new Cron(expr, { timezone: tz || 'UTC', paused: true }).nextRun(new Date(from * 1000));
  return next ? Math.floor(next.getTime() / 1000) : null;
}

/** Deadline for the next successful finish (including grace), or null without a schedule. */
export function computeNextDueAt(input: ScheduleInput): number | null {
  const grace = Math.max(0, input.grace_s || 0);
  if (input.period_s != null && input.period_s > 0) {
    return input.from + input.period_s + grace;
  }
  const expr = input.cron_expr?.trim();
  if (!expr) return null;
  try {
    const next = nextCronRun(expr, input.tz ?? 'UTC', input.from + CLOCK_SLACK_S);
    return next == null ? null : next + grace;
  } catch (err) {
    console.error(`bad schedule ${JSON.stringify(expr)} (${input.tz}): ${err}`);
    return null;
  }
}
