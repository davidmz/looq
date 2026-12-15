-- Rollups of samples (ARCHITECTURE §6.2, §6.4). ts is the start of the interval, UTC seconds.
-- sum and count instead of avg: the next level is computed exactly from the previous one.

CREATE TABLE rollup_5m (
  series_id INTEGER NOT NULL REFERENCES series,
  ts INTEGER NOT NULL,
  min REAL NOT NULL,
  max REAL NOT NULL,
  sum REAL NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (series_id, ts)
) WITHOUT ROWID;

CREATE TABLE rollup_1h (
  series_id INTEGER NOT NULL REFERENCES series,
  ts INTEGER NOT NULL,
  min REAL NOT NULL,
  max REAL NOT NULL,
  sum REAL NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (series_id, ts)
) WITHOUT ROWID;

CREATE TABLE rollup_1d (
  series_id INTEGER NOT NULL REFERENCES series,
  ts INTEGER NOT NULL,
  min REAL NOT NULL,
  max REAL NOT NULL,
  sum REAL NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (series_id, ts)
) WITHOUT ROWID;

-- Watermark of each level: intervals before `done` are rolled up.
CREATE TABLE rollup_marks (
  level TEXT PRIMARY KEY,
  done INTEGER NOT NULL
) WITHOUT ROWID;

-- Intervals before the watermark that got late data and are computed again.
CREATE TABLE rollup_dirty (
  level TEXT NOT NULL,
  series_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (level, series_id, ts)
) WITHOUT ROWID;
