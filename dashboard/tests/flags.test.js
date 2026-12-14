import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAnalyzers } from '../libraries/analyzers.js';
import { reconcile } from '../libraries/reconcile.js';
import { relinkStorage, applyRetention } from '../libraries/storage.js';
import { syncChecks } from '../libraries/sync.js';
import { memoryDb, tempDir } from './helpers.js';

const now = Math.floor(Date.now() / 1000);

function addRun(db, nonce, { ago, storage = null, outcome = 'success' }) {
  db.prepare(
    `INSERT INTO runs (host, nonce, check_slug, finished_at, outcome, result, storage_path)
     VALUES ('h', ?, 'job', ?, ?, 0, ?)`,
  ).run(nonce, (now - ago) * 1_000_000, outcome, storage);
}
const kinds = (db) => db.prepare('SELECT nonce, kind FROM flags ORDER BY nonce').all();

describe('flags', () => {
  it('does not expect a bundle from a host that never sends one', () => {
    const db = memoryDb();
    addRun(db, 'n1', { ago: 7200 });
    reconcile(db);
    assert.deepEqual(kinds(db), []);
  });

  it('flags a missing bundle and clears it when the bundle arrives', () => {
    const db = memoryDb();
    addRun(db, 'n1', { ago: 90_000, storage: '/x' });
    addRun(db, 'n2', { ago: 7200 });
    reconcile(db);
    assert.deepEqual(kinds(db), [{ nonce: 'n2', kind: 'detail_missing' }]);
    db.prepare(`UPDATE runs SET storage_path = '/y' WHERE nonce = 'n2'`).run();
    reconcile(db);
    assert.deepEqual(kinds(db), []);
  });

  it('asks for a canary only on checks tagged canary', (t) => {
    const db = memoryDb();
    addRun(db, 'n1', { ago: 60, storage: tempDir(t) });
    syncChecks(db, [{ slug: 'job', tags: 'backup' }]);
    assert.equal(runAnalyzers(db).created, 0);
    syncChecks(db, [{ slug: 'job', tags: 'backup,canary' }]);
    assert.equal(runAnalyzers(db).created, 1);
  });
});

describe('stored runs', () => {
  const nonce = '01a25ee2-5aa4-7f68-9f82-cb9009fff439';
  function leaf(root) {
    const dir = join(root, 'laptop', 'job', '2026', '12', `2026-12-10T10-18-17-000Z-${nonce}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'run.log'), 'ok\n');
    writeFileSync(join(dir, 'manifest.json'), '{}');
    return dir;
  }

  it('relinks run directories after a rebuild', (t) => {
    const db = memoryDb();
    const root = tempDir(t);
    const dir = leaf(root);
    assert.equal(relinkStorage(db, root).linked, 1);
    assert.equal(db.prepare(`SELECT storage_path FROM runs WHERE host = 'laptop'`).get().storage_path, dir);
  });

  it('keeps everything unless retention is set, then keeps the manifest', (t) => {
    const root = tempDir(t);
    const dir = leaf(root);
    const later = Date.now() + 100 * 86_400_000;
    assert.equal(applyRetention(root, 0, { now: later }).trimmed, 0);
    assert.equal(applyRetention(root, 90, { now: later }).trimmed, 1);
    assert.deepEqual(readdirSync(dir), ['manifest.json']);
  });
});
