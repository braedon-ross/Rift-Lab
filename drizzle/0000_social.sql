CREATE TABLE IF NOT EXISTS social_profiles (
  user_id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  riot_id TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS social_friends (
  user_a TEXT NOT NULL REFERENCES social_profiles(user_id) ON DELETE CASCADE,
  user_b TEXT NOT NULL REFERENCES social_profiles(user_id) ON DELETE CASCADE,
  requester TEXT NOT NULL,
  accepted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b),
  CHECK (requester = user_a OR requester = user_b),
  CHECK (accepted IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS social_friends_user_b ON social_friends(user_b);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS social_wishes (
  user_id TEXT NOT NULL REFERENCES social_profiles(user_id) ON DELETE CASCADE,
  champion TEXT NOT NULL,
  skin_num INTEGER NOT NULL,
  skin_name TEXT NOT NULL,
  PRIMARY KEY (user_id, champion, skin_num)
);
