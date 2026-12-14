-- Idempotent pings, ordered state changes, durable alert retries, missing indexes.

DELETE FROM pings WHERE id NOT IN (SELECT MIN(id) FROM pings GROUP BY host, nonce, phase);
DROP INDEX IF EXISTS pings_since; -- duplicated the primary key
DROP INDEX IF EXISTS pings_run;
CREATE UNIQUE INDEX pings_event ON pings(host, nonce, phase);
CREATE INDEX pings_received ON pings(received_at);

-- state_at: event time (unix us) of the ping that last set status.
ALTER TABLE checks ADD COLUMN state_at INTEGER;
ALTER TABLE checks ADD COLUMN last_success_at INTEGER;
UPDATE checks SET last_success_at = last_ping_at WHERE status = 'up';

-- Bundle state lives in the bundles table; these were written and never read.
ALTER TABLE runs DROP COLUMN bundle_key;
ALTER TABLE runs DROP COLUMN bundle_size;
ALTER TABLE runs DROP COLUMN bundle_uploaded_at;
ALTER TABLE runs DROP COLUMN bundle_pulled_at;

-- Alerts snapshot what happened when they were queued.
ALTER TABLE alerts ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE alerts ADD COLUMN state TEXT;
ALTER TABLE alerts ADD COLUMN reason TEXT;
ALTER TABLE alerts ADD COLUMN summary TEXT;
ALTER TABLE alerts ADD COLUMN run_key TEXT;
ALTER TABLE alerts ADD COLUMN last_success_at INTEGER;
-- Alerts abandoned under the old rules must not start sending again.
UPDATE alerts SET attempts = 54, error = COALESCE(error, 'superseded') WHERE delivered = 0;
CREATE INDEX alerts_pending ON alerts(delivered, next_attempt_at);
CREATE INDEX alerts_check ON alerts(check_id, kind, ts);

-- Changes when the database is rebuilt, so the dashboard knows to reset its cursors.
INSERT OR IGNORE INTO meta (k, v) VALUES ('instance_id', lower(hex(randomblob(16))));

CREATE INDEX tokens_hash ON tokens(hash);
DROP INDEX IF EXISTS bundles_host_nonce;
