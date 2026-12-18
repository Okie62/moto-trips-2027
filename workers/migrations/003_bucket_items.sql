-- Member-submitted Bucket List items.
-- Idempotent. The worker runs this file on startup next to 002_user_management.sql.
-- Does not alter ride_vote, user, or any earlier table.

CREATE TABLE IF NOT EXISTS bucket_item (
  id TEXT NOT NULL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  timing TEXT,
  location TEXT,
  url TEXT,
  created_by_user_id TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
