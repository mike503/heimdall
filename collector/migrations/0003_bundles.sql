-- Encrypted run bundles buffered in R2 until the dashboard pulls them.

CREATE TABLE bundles (
  run_id       TEXT PRIMARY KEY,          -- host-nonce
  host         TEXT NOT NULL,
  nonce        TEXT NOT NULL,
  check_id     TEXT,
  r2_key       TEXT NOT NULL,
  size         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  uploaded_at  INTEGER NOT NULL,          -- unix seconds
  pulled_at    INTEGER
);
CREATE INDEX bundles_unpulled ON bundles(pulled_at, uploaded_at);
CREATE INDEX bundles_host_nonce ON bundles(host, nonce);
