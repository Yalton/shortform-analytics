ALTER TABLE "accounts" ADD COLUMN "backfill_mode" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "backfill_since" timestamp with time zone;--> statement-breakpoint
UPDATE "accounts" SET "backfill_mode" = 'all' WHERE "backfill_mode" IS NULL;
