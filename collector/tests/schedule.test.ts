import { describe, expect, it } from 'vitest';
import { computeNextDueAt, scheduleOverdue, startOverdue } from '../src/schedule';
import { resolveChannels } from '../src/alerts';

describe('computeNextDueAt', () => {
  it('uses period_s + grace', () => {
    expect(
      computeNextDueAt({ period_s: 3600, cron_expr: null, grace_s: 60, from: 1_000_000 }),
    ).toBe(1_000_000 + 3600 + 60);
  });

  it('falls back for cron_expr-only', () => {
    const n = computeNextDueAt({
      period_s: null,
      cron_expr: '0 9 * * *',
      grace_s: 120,
      from: 1_000_000,
    });
    expect(n).toBe(1_000_000 + 86_400 + 120);
  });

  it('returns null without schedule', () => {
    expect(
      computeNextDueAt({ period_s: null, cron_expr: null, grace_s: 60, from: 1 }),
    ).toBeNull();
  });
});

describe('overdue helpers', () => {
  it('detects missed schedule and no-finish', () => {
    expect(scheduleOverdue(100, 101)).toBe(true);
    expect(scheduleOverdue(100, 99)).toBe(false);
    expect(scheduleOverdue(null, 101)).toBe(false);
    expect(startOverdue(100, 30, 131)).toBe(true);
    expect(startOverdue(100, 30, 129)).toBe(false);
  });
});

describe('resolveChannels', () => {
  it('expands default to email+push', () => {
    expect(resolveChannels('default').sort()).toEqual(['email', 'push']);
    expect(resolveChannels('email')).toEqual(['email']);
  });
});
