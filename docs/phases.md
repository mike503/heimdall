# Build phases

| Phase | Deliverable | Done when |
|-------|-------------|-----------|
| 1 | Collector + D1 + `POST /ping` + overdue cron + two alert channels + `last_cron_at` | Overdue fires both channels; recovery on next end; warn honors `alert_on_warn`; unit tests for transitions / grace / rate limit |
| 2 | `heimdall run` / `ping` / `doctor` (host CLI only) | Fail path alerts; `--warn-codes`; offline spool; Windows build |
| 3 | Bundle upload (`age`) + R2 + dashboard puller | Encrypt → upload → pull → verify → decrypt → store → delete; stopped puller raises `collector-lag` |
| 4 | Dashboard admin + history | UI to create/edit checks & tokens; reconciliation; digests; run browser |
| 5 | Hardening | Weekly synthetic alert; token rotation; dashboard/storage restore drill |

## Phase 1 status

**Done:** `POST /ping`, check/token admin APIs, `GET /v1/status` + `/v1/pings`, rate limit (5/min), `next_due_at` on success, overdue scan (`missed` / `no-finish`), alert queue + email (Resend) + push (ntfy), recovery + `alert_on_warn`, prune ~90d, `last_cron_at` + optional `HEARTBEAT_URL`, `POST /v1/test-alert`, schedule unit tests.

**Configure alerts** (collector secrets/vars): `ALERT_EMAIL_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO`, `ALERT_PUSH_URL`. Until set, alerts queue but mark `channel_not_configured`.

## Phase 2 status

**Done:** host CLI `run` / `ping` / `doctor`; `--warn-codes`; ~1m ping retry then offline spool; flush on next send/`doctor`; `meta.spool=stale` (>24h) → collector `spool` alert; per-check overlap lock; Windows `amd64` cross-build (`make dist-all`).

**Not in phase 2:** stdout/stderr capture and `age` bundles (phase 3); dashboard admin UI (phase 4). Admin/`checks sync` stays out of the host CLI.

## Phase 3 status

**Done:** `PUT/GET/DELETE /v1/bundles/<run_id>` + list unpulled; R2 buffer + D1 `bundles` table; `collector-lag` cron; client `heimdall bundle` and `run --bundle auto` (capture `run.log`, age-encrypt, upload when `HEIMDALL_AGE_RECIPIENT` set); dashboard puller (pings + verify SHA-256 → age decrypt → store → DELETE); CI builds client binaries and dashboard image.

**Ops:** mint a collector-role token for the puller; place age private key at `HEIMDALL_AGE_KEY_PATH`; apply D1 migration `0003_bundles` and redeploy the collector; set host `HEIMDALL_AGE_RECIPIENT` to the matching public key.

## Phase 4 status

**Done:** dashboard admin UI (upsert checks, mint host/collector tokens, test alert); run browser (`/runs`, run detail with manifest/`run.log`); reconciliation flags (`detail_missing`, `orphan_bundle`, `outcome_mismatch`) on puller tick + `/digest`; digest page.

**Also:** collector `GET /v1/alerts` + dashboard `/alerts` (delivery state from D1); digest includes alert failures; backup-canary analyzer stub; puller syncs alerts.

**Also:** home page 7-day stacked run chart (inline SVG).

**Still open / polish:** vendored Tabler UI (CDN Tabler for now).

## Phase 5 status

**Done:** weekly synthetic alert (`last_synthetic_at`); `GET/DELETE /v1/tokens` + Admin revoke UI; `GET /v1/checks` + `scripts/sync-checks.mjs` (`--export` / apply); `scripts/restore-drill.mjs` (`--relink`); dashboard `digester.js`; puller auto re-links `storage_path`; unique flags index.

**Optional later:** vendored Tabler assets (CDN is fine for LAN); richer analyzers.
