import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { closeDb, getDb } from '../libraries/db.js';

describe('web', () => {
  let server;
  let base;
  const saved = { ...process.env };

  before(async () => {
    // A port nothing listens on: the collector is "unreachable".
    process.env.HEIMDALL_ENDPOINT = 'http://127.0.0.1:9';
    process.env.HEIMDALL_COLLECTOR_TOKEN = 'x';
    process.env.HEIMDALL_ADMIN_TOKEN = 'x';
    getDb(':memory:')
      .prepare(
        `INSERT INTO runs (host, nonce, check_slug, outcome, summary, finished_at)
         VALUES ('h', 'n1', 'c', 'success', '<script>alert(1)</script>', ?)`,
      )
      .run(Date.now() * 1000);
    server = createApp().listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server.close();
    closeDb();
    process.env = saved;
  });

  it('renders every page while the collector is unreachable', async () => {
    for (const path of ['/', '/runs', '/runs/h/n1', '/alerts', '/flags', '/digest', '/admin']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
    }
  });

  it('escapes host-supplied text and query parameters', async () => {
    for (const path of ['/digest', '/runs?q=%22%3E%3Cscript%3Ealert(1)%3C/script%3E']) {
      const html = await (await fetch(base + path)).text();
      assert.ok(!html.includes('<script>alert(1)'), path);
      assert.ok(html.includes('&lt;script&gt;'), path);
    }
  });

  it('serves its stylesheets locally with a strict content policy', async () => {
    const res = await fetch(base + '/');
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    const html = await res.text();
    const hrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(hrefs.length, 2);
    for (const href of hrefs) assert.equal((await fetch(base + href)).status, 200, href);
  });

  it('refuses cross-site changes', async () => {
    const res = await fetch(base + '/api/admin/test-alert', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(res.status, 403);
  });

  it('reports a collector failure instead of crashing', async () => {
    const res = await fetch(base + '/api/admin/test-alert', { method: 'POST' });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /unreachable/);
  });
});
