#!/usr/bin/env node
import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import dotenv from 'dotenv';
import { configureRender } from './libraries/render.js';
import { getDb } from './libraries/db.js';
import { writeLog } from './libraries/common.js';
import pagesRouter from './routes/pages.js';
import apiRouter from './routes/api.js';

dotenv.config();

const __dirname = dirname(fileURLToPath(import.meta.url));
const viewsRoot = join(__dirname, 'views');
const port = Number(process.env.HEIMDALL_PORT || 8788);

// SQLite for collator data (spec). Tablerock standard/db is MySQL — not used here.
// libraries/render.js mirrors @tablerock/standard/middleware renderPage; phase 4
// can swap to the real package + vendored @tablerock/ui assets.
configureRender({
  viewsRoot,
  publicRoot: join(__dirname, 'public'),
  appName: 'Heimdall',
  writeLog: (level, msg, err) => writeLog(String(level).toLowerCase(), msg, err),
});

getDb();

const app = express();
app.set('trust proxy', 1);
app.use('/css', express.static(join(__dirname, 'public/css')));
app.use('/js', express.static(join(__dirname, 'public/js')));
app.use(express.json());

app.use('/', pagesRouter);
app.use('/api', apiRouter);

app.listen(port, () => {
  writeLog('info', `dashboard listening on :${port}`);
});
