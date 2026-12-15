-- States of series and hosts and their history (ARCHITECTURE §8.1, §8.8).

-- ok | warning | critical | unknown; a new series starts as ok
ALTER TABLE series ADD COLUMN state TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE series ADD COLUMN state_since INTEGER NOT NULL DEFAULT 0;

-- up | down; NULL until the first packet
ALTER TABLE hosts ADD COLUMN state TEXT;
ALTER TABLE hosts ADD COLUMN state_since INTEGER;

CREATE TABLE alert_events (
  id INTEGER PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts,
  -- NULL = an event of the host (up, down)
  series_id INTEGER REFERENCES series,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  -- the value that caused it, in graph units (a rate for COUNTER); NULL for unknown and hosts
  value REAL,
  -- the condition that fired, like ">90"
  condition TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX alert_events_host ON alert_events (host_id, ts);
CREATE INDEX alert_events_series ON alert_events (series_id, ts);
