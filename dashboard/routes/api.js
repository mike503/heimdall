import { Router } from 'express';
import { getDb } from '../libraries/db.js';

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

export default router;
