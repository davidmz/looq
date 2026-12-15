-- Notifications: subscriptions, mutes, channels, the send queue, password resets and the
-- system journal (ARCHITECTURE §8.6, §8.7, §9.3). Times are unix seconds.

-- warning | critical: the lowest level a user wants to hear about (host events always go)
ALTER TABLE users ADD COLUMN notify_level TEXT NOT NULL DEFAULT 'warning';
ALTER TABLE users ADD COLUMN notify_email INTEGER NOT NULL DEFAULT 1;

CREATE TABLE subscriptions (
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts,
  PRIMARY KEY (user_id, host_id)
) WITHOUT ROWID;
CREATE INDEX subscriptions_host ON subscriptions (host_id);

CREATE TABLE mutes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts,
  -- NULL = the whole host
  series_id INTEGER REFERENCES series,
  -- NULL = until cancelled
  until INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX mutes_user ON mutes (user_id);
CREATE INDEX mutes_host ON mutes (host_id);

CREATE TABLE telegram_links (
  user_id INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  linked_at INTEGER NOT NULL
);

-- one-time codes of the bot deep link
CREATE TABLE telegram_codes (
  code TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

-- installation settings; secrets are encrypted with LOOQ_SECRET_KEY
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

-- One row per event, recipient and channel; a loop sends a recipient's rows as one message.
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY,
  -- the same event queued twice adds nothing
  dedup_key TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  channel TEXT NOT NULL,
  host_id INTEGER NOT NULL REFERENCES hosts,
  -- NULL = an event of the host; access to the series is checked again at send time
  series_id INTEGER REFERENCES series,
  -- JSON snapshot of what to say (names, value, units); text is built when sending
  payload TEXT NOT NULL,
  -- pending | sent | failed | cancelled
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX outbox_pending ON outbox (next_attempt_at) WHERE status = 'pending';

CREATE TABLE password_resets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  token_hash BLOB NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE system_events (
  id INTEGER PRIMARY KEY,
  -- the user who did it; NULL = the server
  actor_id INTEGER REFERENCES users ON DELETE SET NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
