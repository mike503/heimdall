# Heimdall

Self-owned dead-man's-switch monitor, ping receiver, and run-log collator.

Hosts `POST /ping` JSON events to a Cloudflare **collector**. The collector tracks check health and run threads, detects missed schedules, and alerts. Encrypted run bundles buffer in R2 until the home **dashboard** pulls them into long-term storage.

## Why this and not Healthchecks.io?

[Healthchecks.io](https://healthchecks.io) is an excellent service (and self-hostable project). Heimdall exists because a few gaps showed up once check count and log needs grew:

| Gap | What Heimdall does instead |
|-----|----------------------------|
| **Cost at scale** | Hosted Healthchecks pricing climbs with check count. Heimdall targets Cloudflare’s free tier for the always-on collector (Workers + D1 + R2), so dozens of checks stay cheap. |
| **Self-hosted SPOF** | Running Healthchecks yourself means *you* keep the monitor up — if that box dies, nothing notices missing jobs. The collector here runs on a highly available edge platform; you do not operate the ping endpoint. |
| **Logs** | Healthchecks is ping/status focused. Heimdall adds **encrypted run-log bundles** (client-side `age`): hosts upload opaque artifacts to R2; the home dashboard pulls, decrypts, and stores them. |
| **Run correlation** | Each execution is a thread `(host, nonce)` with UUID v7 nonce; start/end (and later logs/bundles) share those fields. |
| **Alerts when home is down** | Overdue detection and alert dispatch run in the collector cron, not at home — home being offline does not silence “job never ran” alerts. |
| **No inbound to home** | Dashboard only makes outbound HTTPS. Hosts only make outbound HTTPS. |
| **Secrets out of URLs** | Bearer token in `Authorization`; no check UUID in the path (avoids access-log leakage). |

Protocol details: [docs/protocol.md](./docs/protocol.md).

## Monorepo layout

| Path | Language | Role |
|------|----------|------|
| [`collector/`](./collector/) | TypeScript (Cloudflare Workers) | Always-on ingest — pings, cron, alerts, R2 buffer |
| [`client/`](./client/) | Go | Host-only CLI — wrap commands, ping, upload bundles (no admin) |
| [`dashboard/`](./dashboard/) | Node (Express + Eta) | Home UI + pull job — admin (checks/tokens), history, local storage |
| [`docs/`](./docs/) | Markdown | Protocol notes, examples, phase checklist |

```
hosts                            Cloudflare                         home
heimdall run ──POST /ping──────▶ collector ──▶ D1                   ▲
              ──encrypted──────▶              ──▶ R2 ──pull─────────┤
                                   cron/alerts                       dashboard
                                                                     storage + UI
```

## Quick start

```bash
# Collector (Cloudflare Worker)
cd collector && npm install && npm test && npm run check

# Client
cd client && make smoke
# configure HEIMDALL_ENDPOINT + HEIMDALL_TOKEN (~/.config/heimdall/config.env)
heimdall run --check smoke-test -- true

# Dashboard (local)
cd dashboard && npm install && npm start   # :8788
```

Client recipes: [docs/examples.md](./docs/examples.md), [client/README.md](./client/README.md).

## Design notes

- **Core knows nothing about backups.** Signals are `phase=start|end` plus check health; domain meaning is check `kind`/tags and ping `meta`.
- **Check health** is boolean-ish per check slug; **run history** is keyed by `(host, nonce)`.
- **Host CLI has no admin.** Checks/tokens/schedules are managed in the dashboard (→ collector admin API).
- **Bundles are client-encrypted with `age`.** Cloudflare never sees plaintext logs.

## Status

**Phases 1–5** largely done (alerts UI, token revoke, digester, restore/relink, check export): see [docs/phases.md](./docs/phases.md) and [docs/ops.md](./docs/ops.md).

**CI:** `.github/workflows/ci.yml` runs package tests; `release.yml` (tag `v*` or manual) publishes `heimdall-client-<version>-<os>-<arch>[.exe]` and pushes `ghcr.io/<owner>/heimdall/dashboard:<version>` + `:latest`. Dashboard `compose.yml` defaults to that GHCR image (override with `DASHBOARD_IMAGE` / `PULLER_IMAGE`).
