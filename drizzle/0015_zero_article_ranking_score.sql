ALTER TABLE "topic_article_rankings" DROP CONSTRAINT "topic_article_rankings_score_check";--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD CONSTRAINT "topic_article_rankings_zero_score_check" CHECK ("topic_article_rankings"."score" <> 0 OR NOT "topic_article_rankings"."selected");--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD CONSTRAINT "topic_article_rankings_score_check" CHECK ("topic_article_rankings"."score" BETWEEN 0 AND 10);--> statement-breakpoint
UPDATE "topic_article_rankings" SET "score" = 0, "selected" = false WHERE "score" = 1;
