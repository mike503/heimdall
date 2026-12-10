import { describe, expect, it } from 'vitest';
import { parseRunId } from '../src/bundles';

describe('parseRunId', () => {
  it('parses host-nonce', () => {
    const r = parseRunId('laptop-01a25edb-1711-7a21-8ba8-e60d15018bf9');
    expect(r).toEqual({
      host: 'laptop',
      nonce: '01a25edb-1711-7a21-8ba8-e60d15018bf9',
    });
  });

  it('rejects garbage', () => {
    expect(parseRunId('nope')).toBeNull();
    expect(parseRunId('host-not-a-uuid')).toBeNull();
  });
});
