ALTER TABLE social_profiles ADD COLUMN avatar TEXT NOT NULL DEFAULT 'Ashe';
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN banner TEXT NOT NULL DEFAULT 'Ashe';
--> statement-breakpoint
ALTER TABLE social_wishes ADD COLUMN is_chroma INTEGER;
