import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scanOverdue } from '../src/cron';
import { call, makeEnv } from './d1';

const nonce = (n: number) => `01a25edb-1711-7a21-8ba8-${String(n).padStart(12, '0')}`;
const HOUR = 3600;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});
afterEach(() => vi.useRealTimers());

const advance = (s: number) => vi.setSystemTime(Date.now() + s * 1000);
const nowSec = () => Math.floor(Date.now() / 1000);

async function setup(def: Record<string, unknown> = { period_s: 24 * HOUR, grace_s: HOUR }) {
  const t = makeEnv();
  await call(t.env, 'PUT', '/v1/checks/job', { body: def });
  const ping = (phase: string, n: number, more: Record<string, unknown> = {}) =>
    call(t.env, 'POST', '/ping', {
      body: { version: 1, check: 'job', host: 'h', nonce: nonce(n), phase, timestamp: Date.now() * 1000, ...more },
    });
  const status = () => t.rows('SELECT status FROM checks')[0].status;
  const alerts = (kind: string) => t.rows(`SELECT * FROM alerts WHERE kind = '${kind}' AND channel = 'push'`);
  const scan = () => scanOverdue(t.env, nowSec());
  return { ...t, ping, status, alerts, scan };
}

describe('check state', () => {
  it('alerts once on failure and once on recovery', async () => {
    const t = await setup();
    await t.ping('end', 1, { outcome: 'error' });
    advance(60);
    await t.ping('end', 2, { outcome: 'error' });
    expect(t.status()).toBe('down');
    expect(t.alerts('down')).toHaveLength(1);
    advance(60);
    await t.ping('end', 3, { outcome: 'success' });
    expect(t.status()).toBe('up');
    expect(t.alerts('up')).toHaveLength(1);
    expect(t.alerts('up')[0].state).toBe('recovered');
  });

  it('labels a warning as a warning', async () => {
    const t = await setup({ period_s: HOUR, alert_on_warn: true });
    await t.ping('end', 1, { outcome: 'warn' });
    expect(t.alerts('warning')[0].state).toBe('warning');
  });

  it('ignores a repeated ping', async () => {
    const t = await setup();
    await t.ping('end', 1, { outcome: 'error' });
    const again = await t.ping('end', 1, { outcome: 'error' });
    expect(again.json).toMatchObject({ ok: true, duplicate: true });
    expect(t.rows('SELECT * FROM pings')).toHaveLength(1);
    expect(t.alerts('down')).toHaveLength(1);
  });

  it('ignores a start delivered after its own end', async () => {
    const t = await setup();
    const startedAt = Date.now() * 1000;
    advance(60);
    await t.ping('end', 1, { outcome: 'success' });
    advance(600);
    await t.ping('start', 1, { timestamp: startedAt });
    advance(2 * HOUR);
    await t.scan();
    expect(t.status()).toBe('up');
  });

  it('does not let an older delayed result overwrite a newer one', async () => {
    const t = await setup();
    const earlier = Date.now() * 1000;
    advance(HOUR);
    await t.ping('end', 2, { outcome: 'success' });
    advance(60);
    await t.ping('end', 1, { outcome: 'error', timestamp: earlier });
    expect(t.status()).toBe('up');
  });

  it('stays down when a delayed success belongs to a missed window', async () => {
    const t = await setup({ period_s: HOUR, grace_s: 60 });
    const ranAt = Date.now() * 1000;
    advance(5 * HOUR);
    await t.ping('end', 1, { outcome: 'error', timestamp: ranAt - 1 });
    await t.ping('end', 2, { outcome: 'success', timestamp: ranAt });
    expect(t.status()).toBe('down');
    expect(t.alerts('up')).toHaveLength(0);
  });

  it('catches a job that restarts forever without finishing', async () => {
    const t = await setup({ period_s: HOUR, grace_s: 6 * HOUR });
    for (let i = 0; i < 8; i++) {
      await t.ping('start', i);
      advance(HOUR);
      await t.scan();
    }
    expect(t.alerts('down')).toHaveLength(1);
  });

  it('marks a missed run', async () => {
    const t = await setup({ period_s: HOUR, grace_s: 60 });
    await t.ping('end', 1, { outcome: 'success' });
    advance(HOUR + 120);
    await t.scan();
    expect(t.status()).toBe('down');
    expect(t.alerts('down')[0].reason).toBe('expected run did not happen');
  });

  it('follows cron schedules in the check time zone', async () => {
    const t = await setup({ cron_expr: '0 9 1 * *', tz: 'America/Chicago', grace_s: HOUR });
    advance(6 * HOUR); // 10:00 in Chicago, after this month's run time
    await t.ping('end', 1, { outcome: 'success' });
    const due = t.rows('SELECT next_due_at FROM checks')[0].next_due_at as number;
    expect(new Date(due * 1000).toISOString()).toBe('2027-01-01T16:00:00.000Z');
    advance(2 * 24 * HOUR);
    await t.scan();
    expect(t.status()).toBe('up');
  });

  it('records but never alerts while paused', async () => {
    const t = await setup();
    await call(t.env, 'POST', '/v1/checks/job/pause');
    await t.ping('end', 1, { outcome: 'error' });
    advance(90 * 24 * HOUR);
    await t.scan();
    expect(t.status()).toBe('paused');
    expect(t.rows('SELECT * FROM alerts')).toHaveLength(0);
    await call(t.env, 'POST', '/v1/checks/job/resume');
    expect(t.status()).toBe('new');
  });

  it('raises one spool alert however many stale pings arrive', async () => {
    const t = await setup();
    for (let i = 0; i < 5; i++) await t.ping('end', i, { outcome: 'success', meta: { spool: 'stale' } });
    expect(t.alerts('spool')).toHaveLength(1);
  });

  it('rate limits per check and host', async () => {
    const t = await setup();
    for (let i = 0; i < 30; i++) expect((await t.ping('start', i)).status).toBe(200);
    expect((await t.ping('start', 31)).status).toBe(429);
    expect((await t.ping('start', 32, { host: 'other' })).status).toBe(200);
  });
});
