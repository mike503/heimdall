# Heimdall

[![CI](https://github.com/mike503/heimdall/actions/workflows/ci.yml/badge.svg)](https://github.com/mike503/heimdall/actions/workflows/ci.yml)

A self-owned dead-man's-switch monitor for backups, cron jobs and anything else that must run.
It alerts you when a job **fails** or **never runs**, and keeps each run's log **end-to-end encrypted**
on its way to storage you control.

```mermaid
flowchart LR
  subgraph hosts["Your machines"]
    cli["heimdall run -- backup.sh"]
  end
  subgraph edge["Cloudflare (free tier)"]
    worker["Collector Worker"]
    d1[("D1<br/>state")]
    r2[("R2<br/>encrypted logs")]
    cron["5-minute cron<br/>overdue + alerts"]
  end
  subgraph home["Home"]
    puller["Puller"]
    ui["Dashboard"]
    disk[("SQLite + logs")]
  end
  cli -- "start / end pings" --> worker
  cli -- "age ciphertext" --> worker
  worker --- d1
  worker --- r2
  cron --- d1
  cron -- "email / push" --> you((you))
  puller -- "outbound pull" --> worker
  puller --> disk --> ui
```

## Why

[Healthchecks.io](https://healthchecks.io) is excellent. Heimdall exists for a few things it does not aim to do:

| Need | How Heimdall handles it |
|------|-------------------------|
| Many checks, no per-check price | Runs within Cloudflare's free tier (Workers, D1, R2) at personal scale |
| A monitor that survives your own outage | Detection and alerting run at the edge, not on your hardware |
| The log of the failed run | `age`-encrypted on the host; Cloudflare only ever sees ciphertext |
| Matching start, end and log | Every execution is a `(host, nonce)` thread with a UUID v7 |
| No inbound ports | Hosts and home only make outbound HTTPS requests |
| No secrets in URLs | Bearer tokens in headers, scoped by role and host, individually revocable |

## Features

- Period **or cron** schedules with time zones, grace periods, pause and resume
- Alerts on failure, missed run, run that never finished, warnings, and recovery; retried for about two days
- A wrapper that never gets in the job's way: it starts your command immediately, forwards signals,
  kills the whole process tree on timeout, and still runs the job if monitoring is misconfigured
- Offline tolerance: pings and encrypted logs queue on the host and send later
- Home dashboard: status, run history, logs, alert delivery, reconciliation flags, email digest

## Quick start

**1. Collector** (details: [collector/README.md](./collector/README.md))

```bash
cd collector && npm ci
npx wrangler d1 create heimdall          # put the id in wrangler.toml
npx wrangler r2 bucket create heimdall-bundles
npx wrangler d1 migrations apply heimdall --remote
printf '%s' "$(openssl rand -hex 32)" | npx wrangler secret put ADMIN_TOKEN
npm run deploy
```

**2. Dashboard** (details: [dashboard/README.md](./dashboard/README.md))

```bash
cd dashboard && cp .env.example .env     # endpoint and tokens
docker compose up -d                     # http://127.0.0.1:8788
```

Create a check and a host token on the Settings page.

**3. Host** (details: [client/README.md](./client/README.md))

```bash
cd client && make build
# set HEIMDALL_ENDPOINT and HEIMDALL_TOKEN in ~/.config/heimdall/config.env
bin/heimdall doctor
bin/heimdall run --check nightly-backup --warn-codes 1 -- /usr/local/bin/backup.sh
```

Anything that can `curl` can ping too: see [docs/examples.md](./docs/examples.md).

## Security model

- Hosts hold a public `age` key and a token that can only write as that host.
- The collector stores ciphertext and hashed tokens.
- The dashboard treats everything from job hosts as untrusted: output is escaped, and bundles may
  contain only regular files and directories.
- The dashboard has **no login of its own**. It binds to localhost by default; put an authenticating
  proxy in front of it. See [SECURITY.md](./SECURITY.md).

## Repository

| Path | Stack | Role |
|------|-------|------|
| [`collector/`](./collector/) | TypeScript, Cloudflare Workers | Ingest, state machine, cron, alerts, buffer |
| [`client/`](./client/) | Go, single static binary | Wrap commands, ping, encrypt and upload logs |
| [`dashboard/`](./dashboard/) | Node, Express, SQLite | Pull, decrypt, store, browse, administer |
| [`docs/`](./docs/) | | [Architecture](./docs/architecture.md) · [Protocol](./docs/protocol.md) · [Ops](./docs/ops.md) · [Roadmap](./docs/roadmap.md) |

## Development

```bash
cd collector && npm test && npm run check
cd client    && go test ./... && make build
cd dashboard && npm test
```

## License

[MIT](./LICENSE)
