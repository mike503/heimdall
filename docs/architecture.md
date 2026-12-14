# Architecture

```
hosts (heimdall CLI)           Cloudflare collector            home dashboard
─────────────────────          ─────────────────────           ────────────────
POST /ping (host token) ─────▶ collector → D1                  puller → SQLite + files
bundle upload (age)  ──PUT───▶ R2 buffer           ◀──pull──── UI (view + admin)
                               cron: overdue + alerts ◀─admin─
```

| Piece | Does | Does not |
|-------|------|----------|
| **`heimdall` CLI** (job hosts) | `run` / `ping` / `bundle` / `doctor` with a **host** token | Create checks, mint tokens, change schedules |
| **collector** (Cloudflare) | Always-on ingest, overdue detection, alerts, short buffer | Keep long-term logs, see plaintext |
| **dashboard** (home) | Pull into local storage, manage checks and tokens, show history | Need inbound ports from the internet |

**Check health** is one status per check. **A run** is `(host, nonce)` with a UUID v7 nonce.

## Design decisions

- **State lives at the edge.** Alerting cannot depend on home being up.
- **Arrival order is not event order.** Hosts queue pings while offline, so state changes are
  ordered by event time and duplicates are ignored ([rules](./protocol.md#how-pings-change-a-check)).
- **The job comes first.** No monitoring failure may delay, block or re-code the wrapped command.
- **Host input is untrusted at home.** A compromised host must not reach the dashboard's secrets.
- **The home database is disposable.** It rebuilds from the collector and the stored run folders.
