import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../libraries/bundleStore.js';

describe('sha256Hex', () => {
  it('hashes known input', () => {
    assert.equal(
      sha256Hex(Buffer.from('abc')),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
