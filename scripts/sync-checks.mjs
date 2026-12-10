#!/usr/bin/env node
/**
 * Rebuild / seed collector checks from a JSON manifest (see docs/checks.example.json).
 *
 * Usage:
 *   HEIMDALL_ENDPOINT=https://ping.example.com \
 *   HEIMDALL_ADMIN_TOKEN=… \
 *   node scripts/sync-checks.mjs [path/to/checks.json]
 *
 * Dry-run (print only):
 *   node scripts/sync-checks.mjs --dry-run docs/checks.example.json
 *
 * Export live checks to a file:
 *   node scripts/sync-checks.mjs --export path/to/checks.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const doExport = args.includes('--export');
const pathArg = args.find((a) => !a.startsWith('-')) || 'docs/checks.example.json';
const file = resolve(process.cwd(), pathArg);

const endpoint = (process.env.HEIMDALL_ENDPOINT || '').replace(/\/$/, '');
const token =
  process.env.HEIMDALL_ADMIN_TOKEN ||
  process.env.HEIMDALL_COLLECTOR_TOKEN ||
  process.env.HEIMDALL_TOKEN ||
  '';

if ((!dryRun || doExport) && (!endpoint || !token)) {
  console.error('Need HEIMDALL_ENDPOINT and HEIMDALL_ADMIN_TOKEN (or set --dry-run without --export).');
  process.exit(1);
}

if (doExport) {
  const res = await fetch(`${endpoint}/v1/checks`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    console.error('export failed', data.error || res.status);
    process.exit(1);
  }
  const out = {
    checks: (data.checks || []).map((c) => ({
      slug: c.slug,
      name: c.name,
      kind: c.kind,
      tags: c.tags,
      period_s: c.period_s,
      cron_expr: c.cron_expr,
      tz: c.tz,
      grace_s: c.grace_s,
      alert_on_warn: Boolean(c.alert_on_warn),
      channels: c.channels,
    })),
  };
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`exported ${out.checks.length} checks → ${file}`);
  process.exit(0);
}

const raw = JSON.parse(readFileSync(file, 'utf8'));
const checks = Array.isArray(raw) ? raw : raw.checks;
if (!Array.isArray(checks) || !checks.length) {
  console.error('No checks array in', file);
  process.exit(1);
}

let ok = 0;
for (const c of checks) {
  const slug = c.slug;
  if (!slug) {
    console.error('skip: missing slug', c);
    continue;
  }
  const body = {
    name: c.name || slug,
    kind: c.kind || 'job',
    tags: Array.isArray(c.tags) ? c.tags.join(',') : c.tags || '',
    period_s: c.period_s ?? null,
    cron_expr: c.cron_expr ?? null,
    tz: c.tz || 'UTC',
    grace_s: c.grace_s ?? 3600,
    alert_on_warn: Boolean(c.alert_on_warn),
    channels: c.channels || 'default',
  };
  if (dryRun) {
    console.log('PUT', `/v1/checks/${slug}`, JSON.stringify(body));
    ok++;
    continue;
  }
  const res = await fetch(`${endpoint}/v1/checks/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { ok: false, error: text.slice(0, 200) };
  }
  if (!res.ok || data.ok === false) {
    console.error('FAIL', slug, data.error || res.status);
    process.exitCode = 1;
    continue;
  }
  console.log(data.created ? 'created' : 'updated', slug);
  ok++;
}
console.log(`done: ${ok}/${checks.length}`);
