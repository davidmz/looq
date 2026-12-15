CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts ON DELETE CASCADE,
  plugin TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  interval INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  state TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  UNIQUE (host_id, plugin, key)
);
