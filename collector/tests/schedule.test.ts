import { describe, expect, it } from 'vitest';
import { computeNextDueAt } from '../src/schedule';

const at = (iso: string) => Date.parse(iso) / 1000;

describe('computeNextDueAt', () => {
  it('uses period_s + grace', () => {
    expect(computeNextDueAt({ period_s: 3600, cron_expr: null, grace_s: 60, from: 1_000_000 })).toBe(
      1_000_000 + 3660,
    );
  });

  it('finds the next cron time', () => {
    expect(
      computeNextDueAt({ period_s: null, cron_expr: '0 * * * *', grace_s: 0, from: at('2026-12-01T10:15:00Z') }),
    ).toBe(at('2026-12-01T11:00:00Z'));
  });

  it('counts a finish just before the scheduled minute as that run', () => {
    expect(
      computeNextDueAt({ period_s: null, cron_expr: '0 9 * * *', grace_s: 0, from: at('2026-12-01T08:59:30Z') }),
    ).toBe(at('2026-12-02T09:00:00Z'));
  });

  it('keeps local wall-clock time across a DST change', () => {
    const due = (from: string) =>
      computeNextDueAt({ period_s: null, cron_expr: '0 9 * * *', tz: 'America/Chicago', grace_s: 0, from: at(from) });
    expect(due('2027-03-13T16:00:00Z')).toBe(at('2027-03-14T14:00:00Z'));
    expect(due('2027-03-12T16:00:00Z')).toBe(at('2027-03-13T15:00:00Z'));
  });

  it('returns null without a schedule', () => {
    expect(computeNextDueAt({ period_s: null, cron_expr: null, grace_s: 60, from: 1 })).toBeNull();
  });
});
