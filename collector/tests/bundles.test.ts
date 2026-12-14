import { describe, expect, it } from 'vitest';
import { parseRunId } from '../src/bundles';

describe('parseRunId', () => {
  it('parses host-nonce and lowercases the nonce', () => {
    expect(parseRunId('my-laptop-01A25EDB-1711-7a21-8ba8-e60d15018bf9')).toEqual({
      host: 'my-laptop',
      nonce: '01a25edb-1711-7a21-8ba8-e60d15018bf9',
      runId: 'my-laptop-01a25edb-1711-7a21-8ba8-e60d15018bf9',
    });
  });

  it('rejects garbage', () => {
    expect(parseRunId('nope')).toBeNull();
    expect(parseRunId('host-not-a-uuid')).toBeNull();
    expect(parseRunId('../x-01a25edb-1711-7a21-8ba8-e60d15018bf9')).toBeNull();
  });
});
