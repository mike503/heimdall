import express from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeLog } from './libraries/common.js';
import { sameOrigin, securityHeaders } from './libraries/web.js';
import adminRouter from './routes/admin.js';
import pagesRouter from './routes/pages.js';

const root = dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders, sameOrigin);
  app.use('/css', express.static(join(root, 'public/css')));
  app.use('/js', express.static(join(root, 'public/js')));
  app.use('/vendor/tabler', express.static(join(root, 'node_modules/@tabler/core/dist/css')));
  app.use('/api/admin', adminRouter);
  app.use('/', pagesRouter);
  app.use((err, req, res, _next) => {
    writeLog('error', `${req.method} ${req.path}`, err.message);
    const status = err.status || 500;
    res.status(status).json({ ok: false, error: status === 500 ? 'internal_error' : err.message });
  });
  return app;
}
