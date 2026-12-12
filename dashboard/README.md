# Heimdall dashboard (home)

Home console: pull history/bundles from the Cloudflare collector into local storage, administer checks/tokens, browse runs, and review reconciliation flags/digests.

Ping wire format: [docs/protocol.md](../docs/protocol.md).

## Why SQLite + Tablerock?

Long-term state lives in **SQLite** on one volume (rebuildable from run dirs). Tablerock’s `@tablerock/standard/db` is MySQL-oriented, so this package:

- Uses `better-sqlite3` for storage
- Uses a local `libraries/render.js` with the same `renderPage` shape as `@tablerock/standard/middleware`
- Will vendor Tabler CSS/JS + `@tablerock/ui` partials later (Tablerock is not published publicly yet)

## Local (Node)

```bash
cp .env.example .env
# HEIMDALL_ENDPOINT + HEIMDALL_COLLECTOR_TOKEN (or admin token) → live check table
npm install
npm start              # :8788
npm run puller -- --once
```

Primary tabs: **Status** (`/`), **Runs**, **Alerts**, **Settings** (`/admin`). Digest + Flags live as secondary links under Status.  
Live `/v1/status` when `HEIMDALL_ENDPOINT` + token are set; settings actions need `HEIMDALL_ADMIN_TOKEN` (or admin bearer). Puller also syncs `/v1/alerts`.  
Optional: `npm run digest` (or cron `node digester.js`) emails a 24h summary via Resend when `HEIMDALL_DIGEST_*` is set.

## Docker / Compose

Published image (UI + puller share it):

`ghcr.io/mike503/heimdall/dashboard:<version|latest>`

### Public / production (pull GHCR)

```bash
cp .env.example .env   # tokens + paths under /data
# leave DASHBOARD_IMAGE unset → :latest from GHCR
docker compose up -d
```

### Local iteration (build on this machine)

In `.env`:

```bash
DASHBOARD_IMAGE=heimdall-dashboard:local
PULL_POLICY=build
```

```bash
docker compose up -d --build
```

`PULL_POLICY=build` stops Compose from treating the local tag as a Docker Hub pull.

Host publish port defaults to **8788** (`DASHBOARD_HOST_PORT`) — keep that aligned with nginx `proxy_pass`. Do not reuse `HEIMDALL_PORT` for the publish mapping (shell/env collisions remap the wrong host port).

`.dockerignore` excludes host `node_modules` so `better-sqlite3` is compiled for the image glibc, not the host’s.

### Build / push to GHCR

```bash
# tags :$VERSION and :latest (VERSION from arg, package.json, or git SHA)
./scripts/image.sh build-push           # needs docker login ghcr.io
./scripts/image.sh build-push 0.2.0
# or: npm run image:release -- 0.2.0
```

Release workflow (tag `v*` or manual) also pushes `:version` and `:latest`.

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

Volume `/data` holds SQLite + decrypted run trees. Back up that volume.

## Layout

| Path | Role |
|------|------|
| `server.js` | Dashboard HTTP |
| `puller.js` | Bundle/ping pull loop |
| `compose.yml` | Public GHCR defaults + local image override |
| `scripts/image.sh` | Local build/push to GHCR |
| `schema.sql` | Local SQLite |
| `views/` | Eta + Tabler layout |
| `libraries/db.js` | SQLite open + migrate |
