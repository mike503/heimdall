import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchPendingAlerts, resolveChannels } from '../src/alerts';
import { runCron } from '../src/cron';
import { call, makeEnv } from './d1';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (s: number) => vi.setSystemTime(Date.now() + s * 1000);

describe('alert delivery', () => {
  it('expands default to email+push', () => {
    expect(resolveChannels('default').sort()).toEqual(['email', 'push']);
    expect(resolveChannels('email,email')).toEqual(['email']);
  });

  it('survives a provider outage of several hours', async () => {
    let up = false;
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (up) sent.push((init.headers as Record<string, string>).Title);
      return new Response('x', { status: up ? 200 : 503 });
    });
    const t = makeEnv({ ALERT_PUSH_URL: 'https://push.test' });
    await call(t.env, 'PUT', '/v1/checks/job', { body: { period_s: 60, channels: 'push' } });
    await call(t.env, 'POST', '/ping', {
      body: {
        version: 1,
        check: 'job',
        host: 'h',
        nonce: '01a25edb-1711-7a21-8ba8-e60d15018bf9',
        phase: 'end',
        outcome: 'error',
        timestamp: Date.now() * 1000,
      },
    });
    for (let i = 0; i < 12 * 12; i++) {
      if (i === 8 * 12) up = true;
      await dispatchPendingAlerts(t.env);
      advance(300);
    }
    expect(sent).toEqual(['[heimdall] job down']);
  });

  it('records a heartbeat only after a clean cron pass', async () => {
    const t = makeEnv();
    await runCron(t.env);
    expect(t.rows(`SELECT v FROM meta WHERE k = 'last_cron_at'`)).toHaveLength(1);
    t.db.exec(`DELETE FROM meta WHERE k != 'instance_id'; DROP TABLE bundles`);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runCron(t.env);
    expect(t.rows(`SELECT v FROM meta WHERE k = 'last_cron_at'`)).toHaveLength(0);
  });
});
