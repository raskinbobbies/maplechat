CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (day, event)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  tool TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_status ON feedback(resolved, id);
CREATE INDEX IF NOT EXISTS feedback_created ON feedback(created);

CREATE TABLE IF NOT EXISTS request_limits (
  bucket TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS limits_expiry ON request_limits(expires);

CREATE TABLE IF NOT EXISTS dev_sessions (
  digest TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);
