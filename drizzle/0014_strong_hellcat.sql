ALTER TABLE "topics" RENAME COLUMN "next_article_ranking_at" TO "ranking_retry_at";--> statement-breakpoint
ALTER TABLE "topics" ALTER COLUMN "ranking_retry_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "topics" ALTER COLUMN "ranking_retry_at" DROP NOT NULL;--> statement-breakpoint
UPDATE "topics" SET "ranking_retry_at" = NULL WHERE "ranking_retry_at" <= now();
