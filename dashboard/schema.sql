-- Local collator SQLite (rebuildable from run dirs + collector history).
-- Indexes and columns added after the first release live in libraries/db.js.

CREATE TABLE IF NOT EXISTS checks (
  id            TEXT PRIMARY KEY,
  slug          TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'job',
  tags          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'new',
  last_ping_at  INTEGER,
  synced_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pings (
  id           INTEGER PRIMARY KEY,
  check_slug   TEXT NOT NULL,
  host         TEXT NOT NULL,
  nonce        TEXT NOT NULL,
  phase        TEXT NOT NULL,
  outcome      TEXT,
  result       INTEGER,
  client_ts    INTEGER NOT NULL,
  received_at  INTEGER NOT NULL,
  summary      TEXT,
  meta         TEXT,
  version      INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS pings_run ON pings(host, nonce);

CREATE TABLE IF NOT EXISTS runs (
  host         TEXT NOT NULL,
  nonce        TEXT NOT NULL,
  check_slug   TEXT NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER,
  outcome      TEXT,
  result       INTEGER,
  summary      TEXT,
  meta         TEXT,
  storage_path TEXT,
  PRIMARY KEY (host, nonce)
);

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS flags (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  host       TEXT,
  nonce      TEXT,
  check_slug TEXT,
  kind       TEXT NOT NULL,
  detail     TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id         INTEGER PRIMARY KEY,
  check_id   TEXT,
  check_slug TEXT,
  ts         INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  channel    TEXT NOT NULL,
  delivered  INTEGER NOT NULL DEFAULT 0,
  attempts   INTEGER NOT NULL DEFAULT 0,
  error      TEXT
);
CREATE INDEX IF NOT EXISTS alerts_ts ON alerts(ts);
CREATE INDEX IF NOT EXISTS flags_created ON flags(created_at);
CREATE INDEX IF NOT EXISTS runs_recent ON runs(COALESCE(finished_at, started_at));
CREATE INDEX IF NOT EXISTS runs_finished ON runs(finished_at);
CREATE INDEX IF NOT EXISTS runs_check_host ON runs(check_slug, host);
