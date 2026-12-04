CREATE TABLE IF NOT EXISTS social_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_a TEXT NOT NULL REFERENCES social_profiles(user_id) ON DELETE CASCADE,
  user_b TEXT NOT NULL REFERENCES social_profiles(user_id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  nonce TEXT NOT NULL,
  message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
  sent_at INTEGER NOT NULL,
  UNIQUE (sender, nonce),
  CHECK (user_a < user_b),
  CHECK (sender = user_a OR sender = user_b)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS social_messages_pair_id ON social_messages(user_a, user_b, id DESC);
