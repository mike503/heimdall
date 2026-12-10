import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getDb, closeDb } from '../libraries/db.js';
import { runAnalyzers } from '../libraries/analyzers.js';

describe('analyzers', () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'heimdall-an-'));
    process.env.HEIMDALL_DB = join(dir, 't.sqlite');
    closeDb();
  });
  after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  it('flags missing canary on backup runs', () => {
    const db = getDb();
    const runDir = join(dir, 'run');
    mkdirSync(runDir);
    writeFileSync(join(runDir, 'run.log'), 'ok\n');
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, storage_path, outcome, result, finished_at)
       VALUES ('h', 'n', 'laptop-backup', ?, 'success', 0, ?)`,
    ).run(runDir, Date.now() * 1000);
    const r = runAnalyzers(db);
    assert.ok(r.created >= 1);
    const flag = db.prepare(`SELECT kind FROM flags WHERE nonce = 'n'`).get();
    assert.equal(flag.kind, 'missing_canary');
  });
});
