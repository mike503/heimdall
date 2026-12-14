#!/usr/bin/env node
/**
 * Build the local digest and optionally email it via Resend.
 *
 * Cron example (daily 07:00):
 *   0 7 * * * cd /path/to/heimdall/dashboard && node digester.js
 *
 * Env:
 *   HEIMDALL_DB                 sqlite path (default /data/heimdall.sqlite)
 *   HEIMDALL_DIGEST_HOURS       window (default 24)
 *   HEIMDALL_DIGEST_EMAIL_TO    recipient (required to send)
 *   HEIMDALL_DIGEST_EMAIL_FROM  From: header
 *   HEIMDALL_DIGEST_API_KEY     Resend API key (or ALERT_EMAIL_API_KEY)
 *   HEIMDALL_DASHBOARD_URL      link in body (optional)
 */
import 'dotenv/config';
import { closeDb, getDb } from './libraries/db.js';
import { buildDigest, reconcile } from './libraries/reconcile.js';
import { writeLog } from './libraries/common.js';

const hours = Number(process.env.HEIMDALL_DIGEST_HOURS || 24);
const to = process.env.HEIMDALL_DIGEST_EMAIL_TO || process.env.ALERT_EMAIL_TO || '';
const from =
  process.env.HEIMDALL_DIGEST_EMAIL_FROM ||
  process.env.ALERT_EMAIL_FROM ||
  '';
const apiKey =
  process.env.HEIMDALL_DIGEST_API_KEY || process.env.ALERT_EMAIL_API_KEY || '';
const dash = (process.env.HEIMDALL_DASHBOARD_URL || process.env.DASHBOARD_URL || '').replace(
  /\/$/,
  '',
);

function formatDigest(d) {
  const lines = [
    `Heimdall digest — last ${d.hours}h`,
    ...(d.stale
      ? [`WARNING: data is stale (last full sync: ${d.last_sync_at ? new Date(d.last_sync_at * 1000).toISOString() : 'never'}). Check the puller.`]
      : []),
    `Generated: ${new Date(d.generated_at * 1000).toISOString()}`,
    '',
    `Checks: ${d.checks_total} · down: ${d.checks_down.length ? d.checks_down.join(', ') : 'none'}`,
    `Runs finished: ${d.runs.length}`,
    `Flags: ${d.flags.length}`,
    `Alert delivery issues: ${d.alerts_failed || 0}`,
  ];
  if (d.flags.length) {
    lines.push('', 'Flags:');
    for (const f of d.flags.slice(0, 20)) {
      lines.push(`- ${f.kind} ${f.check_slug || ''} ${f.host}/${f.nonce.slice(0, 8)} — ${f.detail}`);
    }
  }
  if (d.alerts_failed) {
    lines.push('', 'Alert failures:');
    for (const a of d.alerts.filter((x) => !x.delivered && x.error).slice(0, 20)) {
      lines.push(
        `- #${a.id} ${a.kind}/${a.channel} delivered=${a.delivered} err=${a.error || '—'}`,
      );
    }
  }
  if (dash) lines.push('', `Dashboard: ${dash}/digest`);
  return lines.join('\n');
}

async function sendEmail(subject, text) {
  if (!apiKey || !from || !to) {
    return { sent: false, reason: 'email_not_configured' };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`resend ${res.status}: ${body.slice(0, 300)}`);
  }
  return { sent: true };
}

async function main() {
  const db = getDb();
  try {
    reconcile(db);
    const digest = buildDigest(db, { hours });
    const text = formatDigest(digest);
    writeLog('info', 'digest', {
      checks: digest.checks_total,
      down: digest.checks_down.length,
      flags: digest.flags.length,
      alert_fails: digest.alerts_failed,
    });
    if (process.argv.includes('--print')) {
      console.log(text);
    }
    const subject = `Heimdall digest: ${digest.stale ? 'STALE DATA, ' : ''}${digest.checks_down.length} down, ${digest.flags.length} flags`;
    const result = await sendEmail(subject, text);
    if (!result.sent) {
      writeLog('info', 'digest_email_skipped', { reason: result.reason });
      if (!process.argv.includes('--print')) console.log(text);
    } else {
      writeLog('info', 'digest_email_sent', { to });
      console.log('sent to', to);
    }
  } finally {
    closeDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
