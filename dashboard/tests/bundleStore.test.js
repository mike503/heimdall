import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readArtifact } from '../libraries/artifacts.js';
import { extractTarGz, storeBundle } from '../libraries/bundleStore.js';
import { makeTarGz, tempDir } from './helpers.js';

const NONCE = '01a25edb-1711-7a21-8ba8-e60d15018bf9';
const listing = (root, extra = {}) => ({
  ciphertext: Buffer.from('cipher'),
  storageRoot: root,
  host: 'laptop',
  nonce: NONCE,
  checkSlug: 'job',
  uploadedAt: 1_700_000_000,
  ...extra,
});

describe('bundle storage', () => {
  it('stores a plain bundle', async (t) => {
    const dir = tempDir(t);
    const tgz = makeTarGz(dir, { 'run.log': 'hello\n', 'extra/data.json': '{}' });
    const path = await storeBundle(listing(join(dir, 'runs'), { decrypt: async () => tgz }));
    assert.equal(readFileSync(join(path, 'run.log'), 'utf8'), 'hello\n');
    assert.ok(existsSync(join(path, 'extra/data.json')));
    assert.ok(existsSync(join(path, 'bundle.age')));
  });

  it('rejects a bundle containing a symlink and leaves nothing behind', async (t) => {
    const dir = tempDir(t);
    writeFileSync(join(dir, 'secret'), 'SECRET');
    const tgz = makeTarGz(dir, {}, { 'run.log': join(dir, 'secret') });
    await assert.rejects(
      storeBundle(listing(join(dir, 'runs'), { decrypt: async () => tgz })),
      /rejected bundle: SymbolicLink/,
    );
    assert.equal(existsSync(join(dir, 'runs')), false);
  });

  it('rejects path traversal in names from the listing', async (t) => {
    const dir = tempDir(t);
    await assert.rejects(storeBundle(listing(dir, { host: '..' })), /unsafe name/);
  });

  it('rejects a checksum mismatch', async (t) => {
    const dir = tempDir(t);
    await assert.rejects(storeBundle(listing(dir, { expectedSha256: 'ab' })), /sha256 mismatch/);
  });

  it('rejects garbage', async (t) => {
    const dir = tempDir(t);
    await assert.rejects(extractTarGz(Buffer.from('not a tar'), join(dir, 'out')));
  });

  it('never reads through a symlink', (t) => {
    const dir = tempDir(t);
    writeFileSync(join(dir, 'secret'), 'SECRET');
    symlinkSync(join(dir, 'secret'), join(dir, 'run.log'));
    assert.equal(readArtifact(dir, 'run.log'), null);
  });

  it('returns the end of a long log', (t) => {
    const dir = tempDir(t);
    writeFileSync(join(dir, 'run.log'), 'start-----end');
    assert.deepEqual(readArtifact(dir, 'run.log', { maxBytes: 3, tail: true }), { text: 'end', truncated: true });
  });
});
