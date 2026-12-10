import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { relinkStorage } from '../libraries/relink.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('relinkStorage', () => {
  it('links on-disk bundle dirs to runs.storage_path', () => {
    const db = new Database(':memory:');
    db.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, finished_at, outcome)
       VALUES ('laptop', '01a25ee2-5aa4-7f68-9f82-cb9009fff439', 'smoke-test', 1, 'success')`,
    ).run();

    const dir = mkdtempSync(join(tmpdir(), 'heimdall-relink-'));
    const leaf = join(
      dir,
      'laptop',
      'smoke-test',
      '2026',
      '12',
      '2026-12-10T10-18-17-000Z-01a25ee2-5aa4-7f68-9f82-cb9009fff439',
    );
    mkdirSync(leaf, { recursive: true });
    writeFileSync(join(leaf, 'run.log'), 'ok\n');

    const result = relinkStorage(db, dir);
    assert.equal(result.scanned, 1);
    assert.ok(result.linked >= 1);
    const row = db
      .prepare(`SELECT storage_path FROM runs WHERE host = 'laptop'`)
      .get();
    assert.equal(row.storage_path, leaf);

    rmSync(dir, { recursive: true, force: true });
  });
});
