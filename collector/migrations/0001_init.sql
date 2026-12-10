-- Heimdall D1 schema (phase 1)

CREATE TABLE checks (
  id            TEXT PRIMARY KEY,
  slug          TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'job',
  tags          TEXT NOT NULL DEFAULT '',
  period_s      INTEGER,
  cron_expr     TEXT,
  tz            TEXT NOT NULL DEFAULT 'UTC',
  grace_s       INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'new',
  last_ping_at  INTEGER,
  last_start_at INTEGER,
  next_due_at   INTEGER,
  alerted_at    INTEGER,
  alert_on_warn INTEGER NOT NULL DEFAULT 0,
  channels      TEXT NOT NULL DEFAULT 'default',
  created_at    INTEGER NOT NULL
);
CREATE INDEX checks_due ON checks(status, next_due_at);

CREATE TABLE pings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  check_id    TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  type        TEXT NOT NULL,
  level       TEXT NOT NULL DEFAULT 'info',
  rid         TEXT,
  run_id      TEXT,
  exit_status INTEGER,
  summary     TEXT,
  meta        TEXT,
  body        TEXT,
  duration_ms INTEGER
);
CREATE INDEX pings_check_ts ON pings(check_id, ts);
CREATE INDEX pings_rid ON pings(rid);

CREATE TABLE runs (
  rid                TEXT PRIMARY KEY,
  check_id           TEXT NOT NULL,
  run_id             TEXT,
  started_at         INTEGER,
  finished_at        INTEGER,
  outcome            TEXT,
  level              TEXT,
  summary            TEXT,
  meta               TEXT,
  bundle_key         TEXT,
  bundle_size        INTEGER,
  bundle_uploaded_at INTEGER,
  bundle_pulled_at   INTEGER
);

CREATE TABLE alerts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  check_id   TEXT,
  ts         INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  channel    TEXT NOT NULL,
  delivered  INTEGER NOT NULL DEFAULT 0,
  attempts   INTEGER NOT NULL DEFAULT 0,
  error      TEXT
);

CREATE TABLE tokens (
  id         TEXT PRIMARY KEY,
  role       TEXT NOT NULL,
  host       TEXT,
  hash       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
