CREATE TABLE "content_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_comment_id" text NOT NULL,
	"author_display_name" text,
	"comment_text" text,
	"published_at" timestamp with time zone,
	"like_count" bigint,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "content_comments" ADD CONSTRAINT "content_comments_content_id_content_items_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_comments_identity_idx" ON "content_comments" USING btree ("content_id","external_comment_id");--> statement-breakpoint
CREATE INDEX "content_comments_published_idx" ON "content_comments" USING btree ("published_at");