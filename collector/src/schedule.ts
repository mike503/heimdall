/** Scheduling helpers for next_due_at (unix seconds, includes grace). */

export interface ScheduleInput {
  period_s: number | null;
  cron_expr: string | null;
  grace_s: number;
  /** Reference time (unix seconds) — usually now / last success. */
  from: number;
}

/**
 * Compute next_due_at = next expected finish deadline including grace.
 * Phase 1: period_s based. cron_expr without period_s → from + 24h + grace (placeholder).
 */
export function computeNextDueAt(input: ScheduleInput): number | null {
  const grace = Math.max(0, input.grace_s || 0);
  if (input.period_s != null && input.period_s > 0) {
    return input.from + input.period_s + grace;
  }
  if (input.cron_expr && input.cron_expr.trim()) {
    // Full cron parsing lands later; keep a conservative daily deadline so overdue still works.
    return input.from + 86_400 + grace;
  }
  return null;
}

/** True when a started check has exceeded finish grace. */
export function startOverdue(lastStartAt: number | null, grace_s: number, now: number): boolean {
  if (lastStartAt == null) return false;
  return lastStartAt + Math.max(0, grace_s) < now;
}

/** True when next_due_at has passed. */
export function scheduleOverdue(nextDueAt: number | null, now: number): boolean {
  return nextDueAt != null && nextDueAt < now;
}
