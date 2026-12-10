import { describe, expect, it } from 'vitest';

/** Mirror revokeToken id gate (UUID). */
function validTokenId(id: string): boolean {
  return Boolean(id && /^[0-9a-f-]{36}$/i.test(id));
}

describe('revokeToken id validation', () => {
  it('accepts uuid', () => {
    expect(validTokenId('4246034f-6731-43c6-8fc5-410f784be7fc')).toBe(true);
  });

  it('rejects empty and garbage', () => {
    expect(validTokenId('')).toBe(false);
    expect(validTokenId('not-a-uuid')).toBe(false);
    expect(validTokenId('../etc/passwd')).toBe(false);
  });
});
