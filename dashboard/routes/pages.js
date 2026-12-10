import { Router } from 'express';
import { renderPage } from '../libraries/render.js';
import { getDb } from '../libraries/db.js';
import { fetchWorkerStatus } from '../libraries/remote.js';

const router = Router();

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
  const source = remote.ok && remote.checks.length ? 'worker' : 'local';

  return renderPage(req, res, 'home', {
    title: 'Checks',
    checks,
    source,
    lastCronAt: remote.last_cron_at,
    remoteError: remote.error,
  });
});

router.get('/healthz', (_req, res) => {
  res.type('text').send('ok');
});

export default router;
