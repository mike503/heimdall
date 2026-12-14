import { describe, expect, it } from 'vitest';
import { call, makeEnv } from './d1';

const RUN = 'laptop-01a25edb-1711-7a21-8ba8-e60d15018bf9';
const check = (t: ReturnType<typeof makeEnv>) => t.rows('SELECT * FROM checks')[0];

describe('check management', () => {
  it('updates only the fields that are sent', async () => {
    const t = makeEnv();
    await call(t.env, 'PUT', '/v1/checks/job', {
      body: { cron_expr: '0 9 1 * *', tz: 'America/Chicago', channels: 'push' },
    });
    await call(t.env, 'PUT', '/v1/checks/job', { body: { name: 'Renamed' } });
    expect(check(t)).toMatchObject({
      name: 'Renamed',
      cron_expr: '0 9 1 * *',
      tz: 'America/Chicago',
      channels: 'push',
    });
  });

  it('switches schedule type and recomputes the deadline', async () => {
    const t = makeEnv();
    await call(t.env, 'PUT', '/v1/checks/job', { body: {} });
    expect(check(t).next_due_at).toBeNull();
    await call(t.env, 'PUT', '/v1/checks/job', { body: { period_s: 3600 } });
    expect(check(t).next_due_at).not.toBeNull();
    await call(t.env, 'PUT', '/v1/checks/job', { body: { cron_expr: '*/5 * * * *' } });
    expect(check(t).period_s).toBeNull();
  });

  it.each([
    [{ grace_s: -1 }, 'invalid_grace_s'],
    [{ period_s: 0 }, 'invalid_period_s'],
    [{ cron_expr: 'whenever' }, 'invalid_cron_expr'],
    [{ tz: 'Mars/Olympus' }, 'invalid_tz'],
    [{ channels: 'emial' }, 'invalid_channels'],
    [{ period_s: 60, cron_expr: '* * * * *' }, 'period_s_and_cron_expr_are_exclusive'],
  ])('rejects %j', async (body, error) => {
    const t = makeEnv();
    const res = await call(t.env, 'PUT', '/v1/checks/job', { body });
    expect(res).toMatchObject({ status: 400, json: { error } });
  });

  it('deletes a check and its history', async () => {
    const t = makeEnv();
    await call(t.env, 'PUT', '/v1/checks/job', { body: {} });
    expect((await call(t.env, 'DELETE', '/v1/checks/job')).status).toBe(200);
    expect(t.rows('SELECT * FROM checks')).toHaveLength(0);
  });
});

describe('authorization', () => {
  it('scopes tokens by role and host', async () => {
    const t = makeEnv();
    await call(t.env, 'PUT', '/v1/checks/job', { body: {} });
    const host = (await call(t.env, 'POST', '/v1/tokens', { body: { role: 'host', host: 'laptop' } })).json;

    expect((await call(t.env, 'GET', '/v1/status', { token: host.token })).status).toBe(401);
    expect((await call(t.env, 'GET', '/v1/tokens', { token: host.token })).status).toBe(401);
    const foreign = await call(t.env, 'POST', '/ping', {
      token: host.token,
      body: {
        version: 1,
        check: 'job',
        host: 'server',
        nonce: '01a25edb-1711-7a21-8ba8-e60d15018bf9',
        phase: 'start',
        timestamp: 1,
      },
    });
    expect(foreign).toMatchObject({ status: 403, json: { error: 'host_mismatch' } });

    await call(t.env, 'DELETE', `/v1/tokens/${host.id}`);
    expect((await call(t.env, 'PUT', `/v1/bundles/${RUN}`, { token: host.token, body: 'x' })).status).toBe(401);
  });

  it('answers unknown paths and methods', async () => {
    const t = makeEnv();
    expect((await call(t.env, 'GET', '/ping')).status).toBe(405);
    expect((await call(t.env, 'GET', '/nope')).status).toBe(404);
  });
});

describe('bundle buffer', () => {
  it('stores, lists and releases a bundle', async () => {
    const t = makeEnv();
    expect((await call(t.env, 'PUT', `/v1/bundles/${RUN}`, { body: 'cipher' })).status).toBe(200);
    expect((await call(t.env, 'GET', '/v1/bundles?unpulled=1')).json.bundles).toHaveLength(1);
    await call(t.env, 'DELETE', `/v1/bundles/${RUN}`);
    expect((await call(t.env, 'GET', '/v1/bundles?unpulled=1')).json.bundles).toHaveLength(0);
    expect(t.objects.size).toBe(0);
  });
});
