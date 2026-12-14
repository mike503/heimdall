#!/usr/bin/env node
import 'dotenv/config';
import { createApp } from './app.js';
import { writeLog } from './libraries/common.js';
import { getDb } from './libraries/db.js';

const port = Number(process.env.HEIMDALL_PORT || 8788);

getDb();
createApp().listen(port, () => writeLog('info', `dashboard listening on :${port}`));
