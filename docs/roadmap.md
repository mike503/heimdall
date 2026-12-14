# Roadmap

## Done

Ingest and overdue detection, host CLI, encrypted run bundles, dashboard with admin and history,
alert retries, digest and restore tooling.

## Next

- **Dashboard authentication / SSO.** Today a proxy must provide login. Options to explore:
  trusted identity header from the proxy, OIDC, Cloudflare Access.
- **Self-monitoring:** let the puller ping its own check, and alert on a stale `last_cron_at`.
- **Run duration outliers** flagged against a check's history.
- `--meta k=v` on `heimdall run`.
- Collector tests inside the Workers runtime (`@cloudflare/vitest-pool-workers`).

## Ideas

- An independent watchdog on a different provider, watching the collector.
- A storage backend other than SQLite, if anyone outgrows it.
