import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Eta } from 'eta';
import { assetUrl } from './assets.js';
import { writeLog } from './common.js';
import { fmtExact, fmtMinute } from './time.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = join(root, 'public');

// autoEscape stays on: names, summaries and logs come from job hosts.
const eta = new Eta({
  views: join(root, 'views'),
  cache: process.env.NODE_ENV === 'production',
  autoEscape: true,
});

const helpers = {
  asset: (urlPath) => assetUrl(publicRoot, urlPath),
  fmtMinute,
  fmtExact,
};

/** Render views/pages/<page>.eta inside views/layout.eta. */
export function renderPage(res, page, data = {}) {
  const view = { ...helpers, ...data };
  try {
    const body = eta.render(`./pages/${page}`, view);
    const script = existsSync(join(publicRoot, 'js', `${page}.js`)) ? `/js/${page}.js` : null;
    res.send(eta.render('./layout', { ...view, body, script }));
  } catch (error) {
    writeLog('error', `render ${page}`, String(error));
    res.status(500).send('Error rendering page');
  }
}
