-- Distinct new voter tokens per network, for the 24 hour cap.
-- The worker also runs this statement itself (CREATE TABLE IF NOT EXISTS),
-- so an existing database is safe to deploy onto. ip_hash is a salted
-- SHA-256 of the client IP. The raw IP is not stored.
CREATE TABLE IF NOT EXISTS voter_ip_tokens (
  ip_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (ip_hash, token_hash)
);
