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
4. Revoke the old token in D1 when ready:

```sql
UPDATE tokens SET revoked_at = unixepoch() WHERE id = '<old-token-id>';
```

(Admin revoke API can land later; until then use `wrangler d1 execute`.)

## Dashboard restore drill

SQLite is rebuildable:

1. Keep `/data/runs` (or `HEIMDALL_STORAGE`) backed up — contains decrypted bundles.
2. Delete or move `heimdall.sqlite`, restart dashboard/puller.
3. Puller re-fills pings/alerts from the collector; runs get `storage_path` when bundles are present locally (re-link manually or re-pull if still buffered).

## Age key backup

The dashboard private key (`HEIMDALL_AGE_KEY_PATH`) is break-glass for buffered bundles. Back it up offline; hosts only hold the public recipient.
