-- Hosts, graph descriptions and raw samples (ARCHITECTURE §2, §6.1, §6.2). Times are unix seconds.

CREATE TABLE hosts (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  -- SHA-256 of the token; NULL = revoked
  token_hash BLOB UNIQUE,
  hostname TEXT,
  agent_version TEXT,
  os TEXT,
  os_version TEXT,
  arch TEXT,
  -- hub time of the last accepted packet
  last_seen INTEGER,
  -- hub time minus agent time, seconds
  clock_skew INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  archived_at INTEGER,
  deleted_at INTEGER
);

CREATE TABLE graphs (
  id INTEGER PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts,
  key TEXT NOT NULL,
  plugin TEXT NOT NULL,
  title TEXT NOT NULL,
  vlabel TEXT NOT NULL,
  category TEXT NOT NULL,
  interval INTEGER NOT NULL,
  base INTEGER NOT NULL,
  stack INTEGER NOT NULL,
  -- agent time of the last sample with this graph
  last_seen INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  UNIQUE (host_id, key)
);

CREATE TABLE series (
  id INTEGER PRIMARY KEY,
  graph_id INTEGER NOT NULL REFERENCES graphs,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT NOT NULL,
  position INTEGER NOT NULL,
  -- from the plugin: JSON lists of conditions like [">80"]
  warning TEXT NOT NULL,
  critical TEXT NOT NULL,
  -- set in the UI; NULL = the plugin's list
  warning_override TEXT,
  critical_override TEXT,
  last_seen INTEGER NOT NULL,
  UNIQUE (graph_id, key)
);

-- COUNTER series store the rate per second, GAUGE the value as is (ARCHITECTURE §3.4).
CREATE TABLE samples (
  series_id INTEGER NOT NULL REFERENCES series,
  ts INTEGER NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (series_id, ts)
) WITHOUT ROWID;
