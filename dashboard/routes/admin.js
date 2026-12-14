/** JSON endpoints behind the Settings page. They proxy to the collector admin API. */
import { Router, json } from 'express';
import { collector } from '../libraries/collector.js';
import { asyncRoute } from '../libraries/web.js';

const router = Router();
router.use(json({ limit: '64kb' }));

const proxy = (call) => asyncRoute(async (req, res) => res.json(await call(req)));

router.put('/checks/:slug', proxy((req) => collector.upsertCheck(req.params.slug, req.body || {})));
router.delete('/checks/:slug', proxy((req) => collector.deleteCheck(req.params.slug)));
router.post('/checks/:slug/pause', proxy((req) => collector.pauseCheck(req.params.slug)));
router.post('/checks/:slug/resume', proxy((req) => collector.resumeCheck(req.params.slug)));
router.post('/tokens', proxy((req) => collector.createToken(req.body || {})));
router.delete('/tokens/:id', proxy((req) => collector.revokeToken(req.params.id)));
router.post('/test-alert', proxy(() => collector.testAlert()));

export default router;
