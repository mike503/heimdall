# Heimdall collector

Cloudflare Worker — `POST /ping` ingest, D1 state, R2 bundle buffer, cron overdue detection and alerts.

## Production

| Resource | Name |
|----------|------|
| Worker | `heimdall` |
| D1 | `heimdall` (`database_id` in `wrangler.toml`) |
| R2 | `heimdall-bundles` |
| Cron | `*/5 * * * *` |

Point a custom domain at the Worker (see commented `[[routes]]` in `wrangler.toml`).  
`ADMIN_TOKEN` is a Worker secret (also in local `.dev.vars`, gitignored).

## Setup (fresh account)

```bash
cd collector
npm install
npx wrangler login
npx wrangler d1 create heimdall
# paste database_id into wrangler.toml
npx wrangler r2 bucket create heimdall-bundles
npx wrangler d1 migrations apply heimdall --remote
printf '%s' "$(openssl rand -hex 32)" | npx wrangler secret put ADMIN_TOKEN
npm run deploy
```

After pulling new migrations:

```bash
npx wrangler d1 migrations apply heimdall --remote
npm run deploy
```

## Alerts

```bash
npx wrangler secret put ALERT_EMAIL_API_KEY   # Resend
npx wrangler secret put ALERT_PUSH_URL        # e.g. https://ntfy.sh/your-topic
# Non-secret vars in wrangler.toml [vars] or Cloudflare dashboard:
#   ALERT_EMAIL_FROM, ALERT_EMAIL_TO, DASHBOARD_URL
```

Cron (`*/5`) runs the overdue scan, delivers queued alerts and prunes history older than 90 days.
`last_cron_at` and `HEARTBEAT_URL` update only when every step succeeds.
`POST /v1/test-alert` (admin) queues a synthetic alert through `default` channels.  
`GET /v1/alerts` (collector) lists delivery state; `GET/DELETE /v1/tokens` (admin) list/revoke.

## Protocol

See [docs/protocol.md](../docs/protocol.md). Create a check and host token:

```bash
ADMIN=$(grep ADMIN_TOKEN .dev.vars | cut -d= -f2-)
BASE=https://ping.example.com

curl -fsS -X PUT "$BASE/v1/checks/smoke-test" \
  -H "Authorization: Bearer $ADMIN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Smoke test","kind":"job","period_s":86400,"grace_s":3600}'

curl -fsS -X POST "$BASE/v1/tokens" \
  -H "Authorization: Bearer $ADMIN" \
  -H "Content-Type: application/json" \
  -d '{"role":"host","host":"laptop"}'
# save returned token as HEIMDALL_TOKEN
```

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Local wrangler |
| `npm test` | Behaviour tests (real migrations on `node:sqlite`, Node 22.13+) |
| `npm run check` | Type check source and tests |
| `npm run deploy` | Deploy |
