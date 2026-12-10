# Analyzers

Optional plug-ins selected by check slug/`kind`/tags. They read a run’s artifacts and emit reconciliation-style flags. Domain logic lives here (or in the client project), not in the Worker.

Built-in (see `libraries/analyzers.js`):

| Analyzer | Match | Flag |
|----------|-------|------|
| `backup-canary` | check slug contains `backup` | `missing_canary` if `canary.json` absent from stored bundle |

Add more analyzers in `libraries/analyzers.js` (or load from this directory later). Puller runs them each tick after bundles are stored.
