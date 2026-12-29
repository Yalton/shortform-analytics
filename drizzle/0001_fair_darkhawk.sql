ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "uploads_playlist_id" text;--> statement-breakpoint
UPDATE "accounts"
SET "uploads_playlist_id" = CASE
	WHEN "provider" = 'youtube' AND "external_account_id" LIKE 'UC%'
		THEN 'UU' || substring("external_account_id" FROM 3)
	ELSE 'legacy-' || "id"::text
END
WHERE "uploads_playlist_id" IS NULL;--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "uploads_playlist_id" SET NOT NULL;
