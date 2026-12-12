import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fmtExact, fmtMinute, toDate } from '../libraries/time.js';

describe('time format', () => {
  it('formats unix seconds to the minute', () => {
    assert.equal(fmtMinute(1_700_000_000), '2023-11-14 22:13Z');
  });

  it('formats microseconds used by run finished_at', () => {
    const us = 1_700_000_000 * 1_000_000;
    assert.equal(fmtMinute(us), '2023-11-14 22:13Z');
  });

  it('exact keeps full ISO', () => {
    assert.match(fmtExact(1_700_000_000), /^2023-11-14T22:13:20\.000Z$/);
  });

  it('handles empty', () => {
    assert.equal(fmtMinute(null), '—');
    assert.equal(toDate(0), null);
  });
});
