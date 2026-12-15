-- Users, sessions and invites (ARCHITECTURE §9.1). Times are unix seconds.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  -- lower case
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  -- no CHECK: roles are listed in auth/permissions.ts
  role TEXT NOT NULL,
  locale TEXT NOT NULL,
  disabled_at INTEGER,
  created_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  -- SHA-256 of the cookie token
  token_hash BLOB NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE invites (
  id INTEGER PRIMARY KEY,
  -- NULL for the first administrator: they enter the address themselves
  email TEXT,
  role TEXT NOT NULL,
  token_hash BLOB NOT NULL UNIQUE,
  -- NULL: issued by the server or the CLI
  invited_by INTEGER REFERENCES users,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER
);
