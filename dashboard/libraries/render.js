import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Eta } from 'eta';
import { fmtExact, fmtMinute } from './time.js';
import { assetUrl } from './assets.js';

let viewsRoot;
let publicRoot;
let appName = 'Heimdall';
let eta;
let writeLog = () => {};

/** Same shape as @tablerock/standard/middleware configureMiddleware / renderPage. */
export function configureRender(options = {}) {
  if (!options.viewsRoot) throw new Error('configureRender requires viewsRoot');
  viewsRoot = options.viewsRoot;
  publicRoot = options.publicRoot || join(viewsRoot, '..', 'public');
  appName = options.appName || appName;
  writeLog = options.writeLog || writeLog;
  eta = new Eta({
    views: viewsRoot,
    cache: process.env.NODE_ENV === 'production',
    autoEscape: false,
  });
  return eta;
}

function asset(urlPath) {
  return assetUrl(publicRoot, urlPath);
}

export async function renderPage(req, res, pageName, data = {}) {
  if (!eta || !viewsRoot) throw new Error('configureRender() first');
  try {
    const pagePath = join(viewsRoot, 'pages', `${pageName}.eta`);
    const scriptsPath = join(viewsRoot, 'pages', `${pageName}.scripts.eta`);
    const pageContent = await readFile(pagePath, 'utf8');
    const pageScripts = await readFile(scriptsPath, 'utf8').catch(() => '');
    const templateData = {
      appName,
      asset,
      fmtMinute,
      fmtExact,
      ...data,
      user: req.user || null,
    };
    const html = await eta.renderAsync('layout', {
      ...templateData,
      body: eta.renderString(pageContent, templateData),
      pageScripts: pageScripts ? eta.renderString(pageScripts, templateData) : '',
    });
    return res.send(html);
  } catch (error) {
    writeLog('error', `render ${pageName}`, String(error));
    return res.status(500).send('Error rendering page');
  }
}
