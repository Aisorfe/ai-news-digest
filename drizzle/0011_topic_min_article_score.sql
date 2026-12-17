ALTER TABLE "topics" ADD COLUMN "min_article_score" smallint;--> statement-breakpoint
UPDATE "topics" SET "min_article_score" = 6 WHERE "min_article_score" IS NULL;--> statement-breakpoint
ALTER TABLE "topics"
  ALTER COLUMN "min_article_score" SET DEFAULT 6,
  ALTER COLUMN "min_article_score" SET NOT NULL,
  ADD CONSTRAINT "topics_min_article_score_check" CHECK ("min_article_score" BETWEEN 1 AND 10);
