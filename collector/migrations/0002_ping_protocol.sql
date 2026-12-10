-- Native POST /ping protocol: drop Healthchecks-shaped ping columns.

DROP TABLE IF EXISTS pings;
DROP TABLE IF EXISTS runs;

CREATE TABLE pings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  check_id     TEXT NOT NULL,
  host         TEXT NOT NULL,
  nonce        TEXT NOT NULL,
  phase        TEXT NOT NULL,              -- start | end
  outcome      TEXT,                      -- success | warn | error (end)
  result       INTEGER,                   -- process exit code
  client_ts    INTEGER NOT NULL,          -- client unix microseconds
  received_at  INTEGER NOT NULL,          -- server unix microseconds
  summary      TEXT,
  meta         TEXT,
  version      INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX pings_run ON pings(host, nonce, id);
CREATE INDEX pings_check_received ON pings(check_id, received_at);
CREATE INDEX pings_since ON pings(id);

CREATE TABLE runs (
  host               TEXT NOT NULL,
  nonce              TEXT NOT NULL,
  check_id           TEXT NOT NULL,
  started_at         INTEGER,             -- client_ts of start (us)
  finished_at        INTEGER,             -- client_ts of end (us)
  received_start_at  INTEGER,
  received_end_at    INTEGER,
  outcome            TEXT,
  result             INTEGER,
  summary            TEXT,
  meta               TEXT,
  bundle_key         TEXT,
  bundle_size        INTEGER,
  bundle_uploaded_at INTEGER,
  bundle_pulled_at   INTEGER,
  PRIMARY KEY (host, nonce)
);
CREATE INDEX runs_check ON runs(check_id, finished_at);
