import { describe, expect, it } from 'vitest';

// Lightweight unit coverage for the weekly gate math used by maybeWeeklySynthetic.
const WEEK_S = 7 * 24 * 3600;

function shouldFire(now: number, last: number): boolean {
  if (!Number.isFinite(last) || last <= 0) return true;
  return now - last >= WEEK_S;
}

describe('weekly synthetic gate', () => {
  it('fires when never run', () => {
    expect(shouldFire(1_700_000_000, 0)).toBe(true);
  });

  it('skips inside the week', () => {
    const last = 1_700_000_000;
    expect(shouldFire(last + WEEK_S - 1, last)).toBe(false);
  });

  it('fires after a week', () => {
    const last = 1_700_000_000;
    expect(shouldFire(last + WEEK_S, last)).toBe(true);
  });
});
