# Ping protocol (v1)

Heimdall uses a native API — **not** Healthchecks URL shapes. Secrets stay in `Authorization`; event fields are JSON.

## `POST /ping`

**Auth:** `Authorization: Bearer <host-token>` (or admin token for ops).  
If the host token is bound to a hostname, `host` in the body must match.

```json
{
  "version": 1,
  "check": "smoke-test",
  "host": "laptop",
  "timestamp": 1765362690123456,
  "nonce": "01a25edb-1711-7a21-8ba8-e60d15018bf9",
  "phase": "end",
  "outcome": "warn",
  "result": 1,
  "summary": "pruned 12 archives",
  "meta": { "files": 12 }
}
```

| Field | Required | Meaning |
|-------|----------|---------|
| `version` | yes | Schema version (`1`) |
| `check` | yes | Check slug (`a-z0-9_-`) |
| `host` | yes | Hostname label |
| `nonce` | yes | UUID **v7**, frozen for the whole execution |
| `timestamp` | yes | This ping’s client clock (unix **microseconds**; seconds/ms accepted and normalized) |
| `phase` | yes | `start` \| `end` |
| `outcome` | on `end` | `success` \| `warn` \| `error` |
| `result` | no | Process exit code |
| `summary` | no | Short note (truncated ~500 chars) |
| `meta` | no | Flat JSON object |

**Run thread:** `(host, nonce)` — stored as separate columns; conceptually `laptop-<nonce>`. Not sent as a combined string.

`meta` may be up to 8 KiB. Errors come back as `{"ok": false, "error": "<code>"}`.

## How pings change a check

`start` → `started`; `end` with `success` or `warn` → `up`; `end` with `error` → `down`.

- **Idempotent:** one ping per `(host, nonce, phase)`. A repeat returns `"duplicate": true`.
- **Ordered by event time:** a ping older than the one that set the current status is recorded but
  changes nothing. A client clock ahead of the server is clamped to arrival time.
- **A `start` for a finished run** is history only.
- **The finish timer is not reset** by another `start` while one is pending, so a job that restarts
  and dies repeatedly is still reported.
- **A delayed success** whose deadline has already passed does not clear a `down` check.
- **Paused** checks record pings and never alert.
- **Rate limit:** 30 pings per minute per check and host; excess gets `429`.

## Schedules

Set `period_s` (seconds) **or** `cron_expr` (5 fields) with `tz` (IANA name, default `UTC`).
A check is overdue at the next expected time plus `grace_s`. `grace_s` also bounds how long a
started run may take.

**Offline spool:** if the host CLI cannot deliver a ping (about 1 minute of retries for `end`, one attempt for the `start` sent by `run`), it queues locally and flushes later. When any queued ping is older than 24h, the next delivered ping includes `meta.spool: "stale"` and the collector queues a `spool` alert, at most one per check per day (check health unchanged).

### curl

```bash
BASE=https://ping.example.com
TOKEN=…
NONCE=$(uuidgen)   # prefer UUID v7 from the Go client

curl -fsS "$BASE/ping" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"version\":1,\"check\":\"smoke-test\",\"host\":\"laptop\",\"timestamp\":$(date +%s)000000,\"nonce\":\"$NONCE\",\"phase\":\"start\"}"

curl -fsS "$BASE/ping" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"version\":1,\"check\":\"smoke-test\",\"host\":\"laptop\",\"timestamp\":$(date +%s)000000,\"nonce\":\"$NONCE\",\"phase\":\"end\",\"outcome\":\"success\",\"result\":0,\"summary\":\"ok\"}"
```

## Admin / pull (authenticated)

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/v1/checks` | collector/admin | Export check definitions (rebuild / sync-checks) |
| `PUT` | `/v1/checks/<slug>` | admin | Create, or update only the fields sent |
| `POST` | `/v1/checks/<slug>/pause`, `/resume` | admin | Silence / re-arm a check |
| `DELETE` | `/v1/checks/<slug>` | admin | Delete a check and its history |
| `POST` | `/v1/tokens` | admin | Create host/collector token (dashboard) |
| `GET` | `/v1/tokens` | admin | List tokens (no secrets; `?revoked=1` includes revoked) |
| `DELETE` | `/v1/tokens/<id>` | admin | Soft-revoke token (`revoked_at`) |
| `GET` | `/v1/status` | collector/admin | Checks, `last_cron_at`, `instance_id` (changes if the database is rebuilt) |
| `GET` | `/v1/pings?since=<id>` | collector/admin | Incremental ping history |
| `GET` | `/v1/alerts?since=<id>` | collector/admin | Alert queue (`delivered`, `attempts`, `error`) |
| `POST` | `/v1/test-alert` | admin | Queue synthetic alert |

The host CLI does **not** call admin routes.

## Bundles (age-encrypted)

Run id: `<host>-<nonce>` (UUID v7 nonce).

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `PUT` | `/v1/bundles/<run_id>` | host | Upload age ciphertext (max ~25 MiB). Headers: `X-Content-SHA256`, optional `X-Heimdall-Check` |
| `GET` | `/v1/bundles?unpulled=1` | collector | List buffered bundles |
| `GET` | `/v1/bundles/<run_id>` | collector | Download ciphertext (`X-Content-SHA256` response header) |
| `DELETE` | `/v1/bundles/<run_id>` | collector | After local verify+store; marks pulled and deletes R2 object |

Payload is opaque age ciphertext of a gzipped tar (`manifest.json`, `run.log`, optional artifacts) holding only regular files and directories. Cloudflare never sees plaintext.

**Buffer:** 25 MiB per bundle, 2 GiB unpulled in total (`507` when full).

**Collector lag:** cron alerts `collector-lag` when unpulled size ≥ 50% of the ~2 GiB buffer or the oldest unpulled bundle is older than 24 h.
