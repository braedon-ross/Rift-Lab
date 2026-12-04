CREATE TABLE IF NOT EXISTS standalone_accounts (
  username TEXT PRIMARY KEY NOT NULL,
  password_hash TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS standalone_auth_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS standalone_auth_limits_expiration ON standalone_auth_limits(expires_at);
