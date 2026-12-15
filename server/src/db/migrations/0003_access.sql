-- Host groups and access grants (ARCHITECTURE §9.2).

CREATE TABLE groups (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1
);

-- NULL = no group
ALTER TABLE hosts ADD COLUMN group_id INTEGER REFERENCES groups ON DELETE SET NULL;

CREATE TABLE host_access (
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts,
  -- '*' = the whole host, including future categories
  category TEXT NOT NULL,
  PRIMARY KEY (user_id, host_id, category)
) WITHOUT ROWID;
CREATE INDEX host_access_host ON host_access (host_id);

-- Every host of the group, including hosts added later
CREATE TABLE group_access (
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES groups ON DELETE CASCADE,
  PRIMARY KEY (user_id, group_id)
) WITHOUT ROWID;
CREATE INDEX group_access_group ON group_access (group_id);
