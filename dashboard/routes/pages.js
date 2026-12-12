import { Router } from 'express';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { renderPage } from '../libraries/render.js';
import { getDb } from '../libraries/db.js';
import { fetchWorkerStatus } from '../libraries/remote.js';
import { listTokens } from '../libraries/adminRemote.js';
import { buildDigest, reconcile } from '../libraries/reconcile.js';
import { runsByDay, stackedBarsSvg } from '../libraries/charts.js';

const router = Router();

function nav(active) {
  return { active };
}

router.get('/', async (req, res) => {
  const db = getDb();
  const localChecks = db
    .prepare(
      `SELECT slug, name, kind, tags, status, last_ping_at, last_summary
       FROM checks ORDER BY slug`,
    )
    .all();

  const remote = await fetchWorkerStatus();
  const checks = remote.ok && remote.checks.length ? remote.checks : localChecks;
  const source = remote.ok && remote.checks.length ? 'collector' : 'local';

  // Sync remote check rows into local SQLite for history joins.
  if (remote.ok) {
    const upsert = db.prepare(
      `INSERT INTO checks (id, slug, name, kind, tags, status, last_ping_at, last_summary, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         kind = excluded.kind,
         tags = excluded.tags,
         status = excluded.status,
         last_ping_at = excluded.last_ping_at,
         synced_at = excluded.synced_at`,
    );
    const now = Math.floor(Date.now() / 1000);
    const tx = db.transaction((rows) => {
      for (const c of rows) {
        upsert.run(
          c.slug,
          c.slug,
          c.name || c.slug,
          c.kind || 'job',
          c.tags || '',
          c.status || 'new',
          c.last_ping_at ?? null,
          null,
          now,
        );
      }
    });
    tx(remote.checks || []);
  }

  const chart = stackedBarsSvg(runsByDay(db, { days: 7 }));

  return renderPage(req, res, 'home', {
    title: 'Status',
    ...nav('status'),
    checks,
    source,
    lastCronAt: remote.last_cron_at,
    remoteError: remote.error,
    runsChartSvg: chart,
  });
});

router.get('/runs', (req, res) => {
  const db = getDb();
  const q = (req.query.q || '').trim();
  let runs;
  if (q) {
    runs = db
      .prepare(
        `SELECT host, nonce, check_slug, started_at, finished_at, outcome, result, summary, storage_path
         FROM runs
         WHERE host LIKE ? OR nonce LIKE ? OR check_slug LIKE ?
         ORDER BY COALESCE(finished_at, started_at) DESC LIMIT 100`,
      )
      .all(`%${q}%`, `%${q}%`, `%${q}%`);
  } else {
    runs = db
      .prepare(
        `SELECT host, nonce, check_slug, started_at, finished_at, outcome, result, summary, storage_path
         FROM runs ORDER BY COALESCE(finished_at, started_at) DESC LIMIT 100`,
      )
      .all();
  }
  return renderPage(req, res, 'runs', {
    title: 'Runs',
    ...nav('runs'),
    runs,
    q,
  });
});

router.get('/runs/:host/:nonce', (req, res) => {
  const db = getDb();
  const { host, nonce } = req.params;
  const run = db
    .prepare(
      `SELECT host, nonce, check_slug, started_at, finished_at, outcome, result, summary, meta, storage_path, flags
       FROM runs WHERE host = ? AND nonce = ?`,
    )
    .get(host, nonce);
  if (!run) {
    return res.status(404).send('Run not found');
  }
  const pings = db
    .prepare(
      `SELECT id, phase, outcome, result, client_ts, received_at, summary
       FROM pings WHERE host = ? AND nonce = ? ORDER BY id`,
    )
    .all(host, nonce);
  const flags = db
    .prepare(
      `SELECT kind, detail, created_at FROM flags WHERE host = ? AND nonce = ? ORDER BY id`,
    )
    .all(host, nonce);

  let manifest = null;
  let runLog = null;
  if (run.storage_path && existsSync(run.storage_path)) {
    try {
      manifest = JSON.parse(readFileSync(join(run.storage_path, 'manifest.json'), 'utf8'));
    } catch {
      /* ignore */
    }
    try {
      runLog = readFileSync(join(run.storage_path, 'run.log'), 'utf8').slice(0, 50_000);
    } catch {
      /* ignore */
    }
  }

  return renderPage(req, res, 'run', {
    title: `${host}/${nonce.slice(0, 8)}`,
    ...nav('runs'),
    run,
    pings,
    flags,
    manifest,
    runLog,
  });
});

router.get('/admin', async (req, res) => {
  const remote = await fetchWorkerStatus();
  let tokens = [];
  let tokensError = null;
  try {
    const data = await listTokens({ revoked: true });
    tokens = data.tokens || [];
  } catch (err) {
    tokensError = String(err.message || err);
  }
  return renderPage(req, res, 'admin', {
    title: 'Admin',
    ...nav('settings'),
    checks: remote.checks || [],
    tokens,
    tokensError,
    remoteError: remote.error,
    flash: req.query.flash || null,
    tokenPreview: req.query.token || null,
  });
});

router.get('/alerts', (req, res) => {
  const db = getDb();
  const delivered = req.query.delivered == null ? '' : String(req.query.delivered);
  let alerts;
  try {
    if (delivered === '0' || delivered === '1') {
      alerts = db
        .prepare(
          `SELECT id, check_slug, ts, kind, channel, delivered, attempts, error
           FROM alerts WHERE delivered = ? ORDER BY id DESC LIMIT 200`,
        )
        .all(Number(delivered));
    } else {
      alerts = db
        .prepare(
          `SELECT id, check_slug, ts, kind, channel, delivered, attempts, error
           FROM alerts ORDER BY id DESC LIMIT 200`,
        )
        .all();
    }
  } catch {
    alerts = [];
  }
  return renderPage(req, res, 'alerts', {
    title: 'Alerts',
    ...nav('alerts'),
    alerts,
    delivered,
  });
});

router.get('/flags', (req, res) => {
  const db = getDb();
  const flags = db
    .prepare(
      `SELECT id, host, nonce, check_slug, kind, detail, created_at
       FROM flags ORDER BY id DESC LIMIT 200`,
    )
    .all();
  return renderPage(req, res, 'flags', {
    title: 'Flags',
    ...nav('flags'),
    flags,
  });
});

router.get('/digest', (req, res) => {
  const db = getDb();
  reconcile(db);
  const digest = buildDigest(db, { hours: Number(req.query.hours || 24) });
  return renderPage(req, res, 'digest', {
    title: 'Digest',
    ...nav('digest'),
    digest,
  });
});

router.get('/healthz', (_req, res) => {
  res.type('text').send('ok');
});

export default router;
