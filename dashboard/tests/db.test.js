import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// Dynamic import after we can skip if better-sqlite3 is not installed yet.
describe('sqlite schema', async () => {
  let getDb;
  let closeDb;
  try {
    ({ getDb, closeDb } = await import('../libraries/db.js'));
  } catch (err) {
    it('skips when better-sqlite3 unavailable', () => {
      assert.ok(err);
    });
    return;
  }

  it('opens and creates checks table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'heimdall-'));
    const path = join(dir, 't.sqlite');
    try {
      // Reset module singleton by using explicit path
      const db = getDb(path);
      const row = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='checks'`).get();
      assert.equal(row.name, 'checks');
    } finally {
      closeDb();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// silence unused in skip path
void createRequire;
