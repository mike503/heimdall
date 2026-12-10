import { describe, expect, it } from 'vitest';
import { normalizeClientTs, parsePingBody } from '../src/ping';

describe('normalizeClientTs', () => {
  it('accepts seconds, ms, and microseconds', () => {
    expect(normalizeClientTs(1_700_000_000)).toBe(1_700_000_000_000_000);
    expect(normalizeClientTs(1_700_000_000_000)).toBe(1_700_000_000_000_000);
    expect(normalizeClientTs(1_700_000_000_000_000)).toBe(1_700_000_000_000_000);
  });
});

describe('parsePingBody', () => {
  const base = {
    version: 1,
    check: 'smoke-test',
    host: 'laptop',
    timestamp: 1_700_000_000_000_000,
    nonce: '01a25edb-1711-7a21-8ba8-e60d15018bf9',
    phase: 'start',
  };

  it('parses a start ping', () => {
    const r = parsePingBody(base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.phase).toBe('start');
      expect(r.body.nonce).toBe(base.nonce);
    }
  });

  it('requires outcome on end', () => {
    const r = parsePingBody({ ...base, phase: 'end' });
    expect(r.ok).toBe(false);
  });

  it('parses an end ping with outcome', () => {
    const r = parsePingBody({
      ...base,
      phase: 'end',
      outcome: 'warn',
      result: 1,
      summary: 'pruned 12 archives',
      meta: { files: 12 },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.outcome).toBe('warn');
      expect(r.body.result).toBe(1);
    }
  });

  it('rejects outcome on start', () => {
    const r = parsePingBody({ ...base, outcome: 'success' });
    expect(r.ok).toBe(false);
  });
});
