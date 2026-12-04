ALTER TABLE social_profiles ADD COLUMN bio TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN mains TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN discoverable INTEGER NOT NULL DEFAULT 0 CHECK (discoverable IN (0, 1));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS social_profiles_directory ON social_profiles(discoverable, name COLLATE NOCASE);
