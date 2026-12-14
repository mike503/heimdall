import { Router } from 'express';
import { readArtifact } from '../libraries/artifacts.js';
import { runsByDay, stackedBarsSvg } from '../libraries/charts.js';
import { collector } from '../libraries/collector.js';
import { getDb } from '../libraries/db.js';
import { buildDigest } from '../libraries/reconcile.js';
import { renderPage } from '../libraries/render.js';
import { syncChecks } from '../libraries/sync.js';
import { asyncRoute } from '../libraries/web.js';

const router = Router();

const RUN_COLUMNS = `host, nonce, check_slug, started_at, finished_at, outcome, result, summary, storage_path`;
const LOG_BYTES = 100 * 1024;

/** Live status, or the reason it is unavailable. Never throws. */
async function liveStatus() {
  try {
    const data = await collector.status();
    return { ok: true, checks: data.checks || [], lastCronAt: data.last_cron_at, error: null };
  } catch (err) {
    return { ok: false, checks: [], lastCronAt: null, error: err.message };
  }
}

router.get('/', asyncRoute(async (_req, res) => {
  const db = getDb();
  const live = await liveStatus();
  if (live.ok) syncChecks(db, live.checks);
  renderPage(res, 'home', {
    title: 'Status',
    active: 'status',
    checks: live.ok ? live.checks : db.prepare(`SELECT * FROM checks ORDER BY slug`).all(),
    source: live.ok ? 'collector' : 'local',
    lastCronAt: live.lastCronAt,
    remoteError: live.error,
    runsChartSvg: stackedBarsSvg(runsByDay(db)),
  });
}));

router.get('/runs', (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const runs = getDb()
    .prepare(
      `SELECT ${RUN_COLUMNS} FROM runs
       ${q ? 'WHERE host LIKE ? OR nonce LIKE ? OR check_slug LIKE ?' : ''}
       ORDER BY COALESCE(finished_at, started_at) DESC LIMIT 100`,
    )
    .all(...(q ? [like, like, like] : []));
  renderPage(res, 'runs', { title: 'Runs', active: 'runs', runs, q });
});

router.get('/runs/:host/:nonce', (req, res) => {
  const db = getDb();
  const { host, nonce } = req.params;
  const run = db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE host = ? AND nonce = ?`).get(host, nonce);
  if (!run) return res.status(404).send('Run not found');

  renderPage(res, 'run', {
    title: `${run.host}/${run.nonce.slice(0, 8)}`,
    active: 'runs',
    run,
    pings: db
      .prepare(`SELECT phase, outcome, client_ts, summary FROM pings WHERE host = ? AND nonce = ? ORDER BY id`)
      .all(host, nonce),
    flags: db.prepare(`SELECT kind, detail FROM flags WHERE host = ? AND nonce = ? ORDER BY id`).all(host, nonce),
    manifest: readArtifact(run.storage_path, 'manifest.json'),
    runLog: readArtifact(run.storage_path, 'run.log', { maxBytes: LOG_BYTES, tail: true }),
  });
});

router.get('/admin', asyncRoute(async (_req, res) => {
  const live = await liveStatus();
  let tokens = [];
  let tokensError = null;
  try {
    tokens = (await collector.listTokens()).tokens || [];
  } catch (err) {
    tokensError = err.message;
  }
  renderPage(res, 'admin', {
    title: 'Settings',
    active: 'settings',
    checks: live.checks,
    remoteError: live.error,
    tokens,
    tokensError,
  });
}));

router.get('/alerts', (req, res) => {
  const delivered = ['0', '1'].includes(req.query.delivered) ? req.query.delivered : '';
  const alerts = getDb()
    .prepare(
      `SELECT check_slug, ts, kind, channel, delivered, attempts, error FROM alerts
       ${delivered ? 'WHERE delivered = ?' : ''} ORDER BY id DESC LIMIT 200`,
    )
    .all(...(delivered ? [Number(delivered)] : []));
  renderPage(res, 'alerts', { title: 'Alerts', active: 'alerts', alerts, delivered });
});

router.get('/flags', (_req, res) => {
  const flags = getDb()
    .prepare(`SELECT host, nonce, check_slug, kind, detail, created_at FROM flags ORDER BY id DESC LIMIT 200`)
    .all();
  renderPage(res, 'flags', { title: 'Flags', active: 'status', flags });
});

router.get('/digest', (req, res) => {
  const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 90);
  renderPage(res, 'digest', { title: 'Digest', active: 'status', digest: buildDigest(getDb(), { hours }) });
});

router.get('/healthz', (_req, res) => {
  res.type('text').send('ok');
});

export default router;
