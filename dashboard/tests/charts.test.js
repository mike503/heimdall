import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { runsByDay, stackedBarsSvg } from '../libraries/charts.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('charts', () => {
  it('buckets runs by day and renders svg', () => {
    const db = new Database(':memory:');
    db.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
    const now = 1_700_000_000;
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, started_at, finished_at, outcome, result)
       VALUES ('h', 'n1', 'c', ?, ?, 'success', 0)`,
    ).run((now - 100) * 1e6, (now - 50) * 1e6);
    db.prepare(
      `INSERT INTO runs (host, nonce, check_slug, started_at, finished_at, outcome, result)
       VALUES ('h', 'n2', 'c', ?, ?, 'fail', 1)`,
    ).run((now - 86400 - 100) * 1e6, (now - 86400 - 50) * 1e6);

    const series = runsByDay(db, { days: 7, now });
    assert.equal(series.labels.length, 7);
    assert.ok(series.success.reduce((a, b) => a + b, 0) >= 1);
    assert.ok(series.fail.reduce((a, b) => a + b, 0) >= 1);

    const svg = stackedBarsSvg(series);
    assert.match(svg, /<svg/);
    assert.match(svg, /#2fb344/);
  });
});
