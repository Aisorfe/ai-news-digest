CREATE TABLE "google_news_link_cache" (
	"google_url" text PRIMARY KEY NOT NULL,
	"canonical_url" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "google_news_link_cache_expires_at_idx" ON "google_news_link_cache" USING btree ("expires_at");