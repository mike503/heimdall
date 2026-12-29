# AI Agent Patterns — heimdall

**Project goal:** Healthchecks-style monitor with encrypted run-log collation. Cloudflare collector + Go host CLI + home dashboard.

**Layout:** monorepo. Default branch **`main`**.

## Universal rules

1. **Never commit secrets** — `.env`, `.dev.vars`, age private keys, host/collector tokens, local design dumps.
2. **Three packages, one product** — change the ping/bundle wire format in `collector/` and update `client/` + `dashboard/` in the same change when possible.
3. **Self-validate** — after edits: `collector/` unit tests / `tsc`; `client` `go test` + `make build`; `dashboard` tests when present. Do not deploy to Cloudflare or hit live alert channels unless asked.
4. **Git: commit and push to `main` freely; version tags and releases wait until the operator asks.** No branches/PRs unless asked.

## Package map

| Path | Entry | Notes |
|------|--------|--------|
| `collector/` | `src/index.ts` | Cloudflare Worker — `POST /ping`, cron, alerts, admin API |
| `client/` | `cmd/heimdall` | Host-only CLI (`run`/`ping`/`bundle`/`doctor`); never admin |
| `dashboard/` | `server.js` + `puller.js` | Home UI + pull job; admin UI talks to collector admin API |
| `docs/` | `protocol.md` | Wire format |

## Naming

- **collector** = Cloudflare ingest (nanny / always-on)
- **dashboard** = home console (view + admin + download into local storage)
- **client** = host sender → collector

## Protocol (do not regress)

- `POST /ping` + Bearer auth; JSON body with `host` + `nonce` (UUID v7) as the run thread.
- No Healthchecks path-UUID ping API.
- Check health is per slug; run history is `(host, nonce)`.
- Pings are idempotent and may arrive late or out of order (rules: `docs/protocol.md`).
- Anything from a job host is untrusted in the dashboard: keep escaping on, never follow links in bundles.
- In `heimdall run`, no monitoring failure may delay, block or re-code the wrapped command.
- **Admin stays out of the host CLI** — checks/tokens/schedules are dashboard → collector admin API.

## Coding standards

- Collector Workers: TypeScript, ESM, 2-space indent; keep ping path fast (alert dispatch in cron).
- Go: `CGO_ENABLED=0`, packages under `internal/`, `cmd/` + `internal/cli` layout.
- Dashboard: ESM Node, Express + Eta; SQLite via `better-sqlite3`.
- No trailing whitespace; files end with a single newline.
