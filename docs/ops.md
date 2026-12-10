# Ops notes (phase 5+)

## Alert visibility

Heimdall tracks every alert attempt in D1 (`alerts`: `delivered`, `attempts`, `error`).  
Dashboard `/alerts` (and digest) shows the pulled copy — no need to query Resend/ntfy for “did we fire?”

- `delivered=1`, `error` null → provider accepted the send
- `error=channel_not_configured` → secret/var missing
- other `error` → provider HTTP/body snippet

Weekly cron also queues a `synthetic` alert so a silent channel is noticed.

## Token rotation

1. Mint a new host or collector token in the dashboard Admin UI (or `POST /v1/tokens`).
2. Deploy the new token to hosts (`~/.config/heimdall/config.env`) or the puller (`.env`).
3. Confirm `heimdall doctor` / puller tick succeeds.
4. Revoke the old token from Admin → Tokens (or `DELETE /v1/tokens/<id>`).

## Rebuild checks from manifest

Canonical check list lives in Git as JSON (human YAML twin: `docs/checks.example.yaml`).

```bash
# dry-run
node scripts/sync-checks.mjs --dry-run docs/checks.example.json

# export live definitions
HEIMDALL_ENDPOINT=… HEIMDALL_ADMIN_TOKEN=… \
  node scripts/sync-checks.mjs --export path/to/checks.json

# apply against live collector
HEIMDALL_ENDPOINT=https://ping.example.com \
HEIMDALL_ADMIN_TOKEN=… \
  node scripts/sync-checks.mjs path/to/checks.json
```

Each entry is a `PUT /v1/checks/<slug>` upsert — safe to re-run after D1 wipe or accidental deletes. History/pings are not restored this way.

## Dashboard restore drill

SQLite is rebuildable. Non-destructive check:

```bash
HEIMDALL_DB=/data/heimdall.sqlite HEIMDALL_STORAGE=/data/runs \
  node scripts/restore-drill.mjs
```

Re-link existing decrypted bundles into `runs.storage_path` (also runs each puller tick):

```bash
HEIMDALL_DB=/data/heimdall.sqlite HEIMDALL_STORAGE=/data/runs \
  node scripts/restore-drill.mjs --relink
```

To force a meta rebuild (moves sqlite aside):

```bash
HEIMDALL_DB=/data/heimdall.sqlite node scripts/restore-drill.mjs --reset-db
# then restart puller / dashboard; puller re-links storage automatically
```

Manual steps:

1. Keep `/data/runs` (or `HEIMDALL_STORAGE`) backed up — contains decrypted bundles.
2. Delete or move `heimdall.sqlite`, restart dashboard/puller.
3. Puller re-fills pings/alerts from the collector; runs get `storage_path` when bundles are present locally (re-link manually or re-pull if still buffered).
4. Optionally re-seed collector checks with `scripts/sync-checks.mjs` if D1 was also wiped.

## Nightly digest email

On the dashboard host:

```bash
# once: set HEIMDALL_DIGEST_EMAIL_* (+ API key) in dashboard .env
cd dashboard && node digester.js --print   # preview
# cron: 0 7 * * * cd …/dashboard && node digester.js
```

## Age key backup

The dashboard private key (`HEIMDALL_AGE_KEY_PATH`) is break-glass for buffered bundles. Back it up offline; hosts only hold the public recipient.
