# Heimdall dashboard (home)

Home console: pull history/bundles from the Cloudflare collector into local storage, administer checks/tokens, browse runs, and review reconciliation flags/digests.

Ping wire format: [docs/protocol.md](../docs/protocol.md).

## Why SQLite + Tablerock?

Long-term state lives in **SQLite** on one volume (rebuildable from run dirs). Tablerock’s `@tablerock/standard/db` is MySQL-oriented, so this package:

- Uses `better-sqlite3` for storage
- Uses a local `libraries/render.js` with the same `renderPage` shape as `@tablerock/standard/middleware`
- Will vendor Tabler CSS/JS + `@tablerock/ui` partials in phase 4 (Tablerock is not published publicly yet)

## Local

```bash
cp .env.example .env
# HEIMDALL_ENDPOINT + HEIMDALL_COLLECTOR_TOKEN (or admin token) → live check table
npm install
npm start              # :8788
npm run puller -- --once
```

Pages: `/` checks, `/runs` history, `/alerts` (collector queue), `/admin` checks/tokens, `/flags`, `/digest`.  
Live `/v1/status` when `HEIMDALL_ENDPOINT` + token are set; admin actions need `HEIMDALL_ADMIN_TOKEN` (or admin bearer). Puller also syncs `/v1/alerts`.  
Optional: `npm run digest` (or cron `node digester.js`) emails a 24h summary via Resend when `HEIMDALL_DIGEST_*` is set.

## Docker

```bash
cp .env.example .env   # fill tokens / paths under /data
docker compose up -d --build
```

`.dockerignore` must exclude host `node_modules` — a Debian 13 host builds `better-sqlite3` against newer glibc than `node:22-bookworm-slim`.

## Puller

```bash
# one-shot
node puller.js --once

# or via compose (dashboard + puller share /data)
docker compose up -d
```

Requires `HEIMDALL_ENDPOINT`, `HEIMDALL_COLLECTOR_TOKEN` (role `collector`), and
`HEIMDALL_AGE_KEY_PATH` (age identity that matches hosts’ `HEIMDALL_AGE_RECIPIENT`).

Each tick: incremental `/v1/pings`, then for each unpulled bundle — download, verify SHA-256,
`age -d`, extract under `HEIMDALL_STORAGE/<host>/<check>/<yyyy>/<mm>/…`, then `DELETE` remote.
If the puller stops, the collector cron raises `collector-lag` after 24h or when the buffer
is over half full.

## Docker

```bash
docker compose up -d --build
```

Volume `/data` holds SQLite + decrypted run trees. Back up that volume.

## Layout

| Path | Role |
|------|------|
| `server.js` | Dashboard HTTP |
| `puller.js` | Bundle/ping pull loop |
| `schema.sql` | Local SQLite |
| `views/` | Eta + Tabler layout |
| `libraries/db.js` | SQLite open + migrate |
