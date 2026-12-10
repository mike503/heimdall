# Architecture (short)

```
hosts (heimdall CLI)           Cloudflare collector            home dashboard
─────────────────────          ─────────────────────           ────────────────
POST /ping (host token) ─────▶ collector → D1                  puller → local storage
bundle upload (age)  ──PUT───▶ R2 buffer                       UI (view + admin)
                               cron: overdue + alerts                │
                                      ▲                              │
                                      └──── admin API ◀──────────────┘
```

**Roles**

| Piece | Does | Does not |
|-------|------|----------|
| **`heimdall` CLI** (job hosts) | `run` / `ping` / `bundle` / `doctor` with **host** token | Create checks, mint tokens, change schedules |
| **collector** (Cloudflare) | Always-on ingest, overdue, alerts, short buffer | Store long-term logs at home |
| **dashboard** (home) | Pull into local storage; UI to manage checks/tokens; view history | Need inbound ports from the internet |

**Check health:** one status per check slug.  
**Run thread:** `(host, nonce)` with UUID v7 nonce — see [protocol.md](./protocol.md).
