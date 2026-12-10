import { Router } from 'express';
import { getDb } from '../libraries/db.js';
import {
  upsertCheck,
  createToken,
  listTokens,
  revokeToken,
  testAlert,
} from '../libraries/adminRemote.js';
import { reconcile, buildDigest } from '../libraries/reconcile.js';

const router = Router();

router.get('/checks', (_req, res) => {
  const db = getDb();
  const checks = db.prepare(`SELECT * FROM checks ORDER BY slug`).all();
  res.json({ checks });
});

router.get('/status', (_req, res) => {
  const db = getDb();
  const meta = Object.fromEntries(
    db.prepare(`SELECT k, v FROM meta`).all().map((r) => [r.k, r.v]),
  );
  res.json({ meta });
});

router.get('/runs', (req, res) => {
  const db = getDb();
  const limit = Math.min(Number(req.query.limit || 50), 200);
  const runs = db
    .prepare(
      `SELECT host, nonce, check_slug, started_at, finished_at, outcome, result, summary, storage_path
       FROM runs ORDER BY COALESCE(finished_at, started_at) DESC LIMIT ?`,
    )
    .all(limit);
  res.json({ runs });
});

router.post('/admin/checks/:slug', async (req, res) => {
  try {
    const data = await upsertCheck(req.params.slug, req.body || {});
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.post('/admin/tokens', async (req, res) => {
  try {
    const data = await createToken(req.body || {});
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.get('/admin/tokens', async (req, res) => {
  try {
    const data = await listTokens({ revoked: req.query.revoked === '1' });
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.delete('/admin/tokens/:id', async (req, res) => {
  try {
    const data = await revokeToken(req.params.id);
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.post('/admin/test-alert', async (_req, res) => {
  try {
    const data = await testAlert();
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.post('/reconcile', (_req, res) => {
  const result = reconcile(getDb());
  res.json({ ok: true, ...result });
});

router.get('/digest', (req, res) => {
  const hours = Number(req.query.hours || 24);
  res.json(buildDigest(getDb(), { hours }));
});

router.get('/alerts', (req, res) => {
  const db = getDb();
  const delivered = req.query.delivered;
  try {
    let alerts;
    if (delivered === '0' || delivered === '1') {
      alerts = db
        .prepare(
          `SELECT * FROM alerts WHERE delivered = ? ORDER BY id DESC LIMIT 200`,
        )
        .all(Number(delivered));
    } else {
      alerts = db.prepare(`SELECT * FROM alerts ORDER BY id DESC LIMIT 200`).all();
    }
    res.json({ alerts });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

export default router;
