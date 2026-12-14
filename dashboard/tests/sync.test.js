import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest } from '../libraries/reconcile.js';
import { checkInstance, pullAlerts, pullPings, syncChecks } from '../libraries/sync.js';
import { memoryDb } from './helpers.js';

const now = Math.floor(Date.now() / 1000);
const page = (rows, since) => rows.filter((r) => r.id > since);

describe('collector sync', () => {
  it('updates an alert that is delivered after it was first pulled', async () => {
    const db = memoryDb();
    const rows = [{ id: 1, ts: now, kind: 'down', channel: 'push', delivered: 0, attempts: 0 }];
    const api = { alerts: async (since) => ({ alerts: page(rows, since) }) };
    await pullAlerts(db, api);
    rows[0] = { ...rows[0], delivered: 1, attempts: 1 };
    await pullAlerts(db, api);
    assert.equal(db.prepare('SELECT delivered FROM alerts').get().delivered, 1);
  });

  it('merges start and end pings into one run', async () => {
    const db = memoryDb();
    const base = { check_slug: 'job', host: 'h', nonce: 'n', received_at: 1 };
    const pings = [
      { ...base, id: 1, phase: 'start', client_ts: 10 },
      { ...base, id: 2, phase: 'end', client_ts: 20, outcome: 'success', result: 0 },
    ];
    const api = { pings: async (since) => ({ pings: page(pings, since) }) };
    assert.equal(await pullPings(db, api), 2);
    assert.equal(await pullPings(db, api), 0);
    assert.deepEqual(db.prepare('SELECT started_at, finished_at, outcome FROM runs').get(), {
      started_at: 10,
      finished_at: 20,
      outcome: 'success',
    });
  });

  it('mirrors checks, including removals, so the digest sees what is down', () => {
    const db = memoryDb();
    syncChecks(db, [{ slug: 'a', status: 'down' }, { slug: 'b', status: 'up' }]);
    assert.deepEqual(buildDigest(db).checks_down, ['a']);
    syncChecks(db, [{ slug: 'b', status: 'up' }]);
    assert.equal(buildDigest(db).checks_total, 1);
  });

  it('marks a digest stale when the puller has not completed', () => {
    assert.equal(buildDigest(memoryDb()).stale, true);
  });

  it('resets cursors when the collector database is rebuilt', () => {
    const db = memoryDb();
    assert.equal(checkInstance(db, 'one'), false);
    db.prepare(`INSERT INTO meta (k, v) VALUES ('last_ping_id', '99')`).run();
    assert.equal(checkInstance(db, 'one'), false);
    assert.equal(checkInstance(db, 'two'), true);
    assert.equal(db.prepare(`SELECT v FROM meta WHERE k = 'last_ping_id'`).get(), undefined);
  });
});
