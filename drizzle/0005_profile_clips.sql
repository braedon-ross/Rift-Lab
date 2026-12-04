CREATE TABLE IF NOT EXISTS social_clips (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES social_profiles(user_id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
  mime TEXT NOT NULL CHECK (mime IN ('video/mp4', 'video/webm')),
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS social_clips_user ON social_clips(user_id, created_at DESC);
