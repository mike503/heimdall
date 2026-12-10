# Analyzers

Optional plug-ins selected by a check’s `kind`/tags. They read a run’s `meta` and artifacts and emit flags. Domain logic lives here (or in the client project), not in the Worker.

Example (phase 4): a backup analyzer that flags mass-change or a missing canary.
