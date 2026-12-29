# Heimdall dashboard

The home side: pulls history and encrypted run logs from the collector into local storage, and
serves a web UI for status, runs, alerts, flags and settings.

**It has no login of its own.** It can create tokens and change checks, so keep it on localhost or
behind a proxy that authenticates. Have the proxy pass the original `Host` header
(nginx: `proxy_set_header Host $host;`); cross-site requests are refused.

## Run with Compose

```bash
cp .env.example .env      # endpoint, tokens, age key path
docker compose up -d      # UI on http://127.0.0.1:8788, plus the puller
```

- Image: `ghcr.io/mike503/heimdall/dashboard:<version|latest>`
- Data lives in `./data` (`/data` in the container): SQLite, decrypted runs and your `age` identity.
  It must be writable by uid 1000 (rootless Podman: `userns_mode: keep-id:uid=1000,gid=1000`). Back it up.
- To join a reverse proxy's Docker network, copy `compose.proxy.example.yml` to
  `compose.override.yml`.
- Build locally with `DASHBOARD_IMAGE=heimdall-dashboard:local PULL_POLICY=build docker compose up -d --build`.

Create the key pair once, keep the private half here and give hosts the public half:

```bash
age-keygen -o age.key     # then install it as ./data/age.key, readable by uid 1000
```

## Run with Node

Needs Node 22+ and the `age` and `tar` commands.

```bash
npm ci
npm start                 # UI on :8788
npm run puller -- --once  # one pull pass
npm run digest            # email or print a 24h summary
npm test
```

## Tokens

| Variable | Used for |
|----------|----------|
| `HEIMDALL_COLLECTOR_TOKEN` | Puller and live status (read and delete bundles) |
| `HEIMDALL_ADMIN_TOKEN` | Settings page only |

## What the puller does

Each pass (default every 5 minutes): mirror check definitions, fetch new pings and alert states,
then for each bundle verify SHA-256, decrypt, extract and only then delete it from the collector.
Bundles with anything other than regular files and directories are rejected and left in place.
The digest warns when no pass has fully succeeded within an hour.

## Analyzers

Opt-in checks on bundle contents, selected by check tag (`libraries/analyzers.js`). A check tagged
`canary` is flagged when a bundle lacks `canary.json`.

## Layout

| Path | Role |
|------|------|
| `server.js`, `app.js`, `routes/` | Web UI |
| `puller.js`, `libraries/sync.js` | Pull loop |
| `libraries/bundleStore.js` | Verify, decrypt, safely extract |
| `schema.sql`, `libraries/db.js` | SQLite |
| `views/`, `public/` | Eta templates, Tabler (served locally) |
