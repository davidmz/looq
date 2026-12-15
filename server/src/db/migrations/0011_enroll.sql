-- One-time codes that an installing agent exchanges for its host token (POST /enroll).
CREATE TABLE enroll_codes (
  id INTEGER PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts ON DELETE CASCADE,
  -- SHA-256 of the code
  code_hash BLOB NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX enroll_codes_host ON enroll_codes (host_id);
