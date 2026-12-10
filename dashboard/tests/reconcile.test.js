import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getDb, closeDb } from '../libraries/db.js';
import { reconcile, buildDigest } from '../libraries/reconcile.js';

describe('reconcile', () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-rec-'));
    process.env.HEIMDALL_DB = join(dir, 't.sqlite');
    closeDb();
  });
  after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  it('flags detail_missing for old success without bundle', () => {
    const db = getDb();
    const oldUs = (Math.floor(Date.now() / 1000) - 7200) * 1_000_000;
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, finished_at, outcome, result)
       VALUES ('h', 'n1', 'c', ?, 'success', 0)`,
    ).run(oldUs);
    const r = reconcile(db);
    assert.ok(r.created >= 1);
    const flag = db.prepare(`SELECT kind FROM flags WHERE nonce = 'n1'`).get();
    assert.equal(flag.kind, 'detail_missing');
  });

  it('builds a digest', () => {
    const db = getDb();
    const d = buildDigest(db, { hours: 24 });
    assert.equal(typeof d.generated_at, 'number');
    assert.ok(Array.isArray(d.flags));
  });
});
