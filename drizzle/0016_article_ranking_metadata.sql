ALTER TABLE "topic_article_rankings" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD COLUMN "criteria_version" integer;--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD COLUMN "scored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD CONSTRAINT "topic_article_rankings_score_metadata_check" CHECK ((
        "topic_article_rankings"."source" IS NULL AND "topic_article_rankings"."criteria_version" IS NULL AND "topic_article_rankings"."scored_at" IS NULL
      ) OR (
        "topic_article_rankings"."score" IS NOT NULL AND "topic_article_rankings"."source" IS NOT NULL
        AND "topic_article_rankings"."source" IN ('llm', 'llm_fallback', 'local')
        AND "topic_article_rankings"."criteria_version" IS NOT NULL AND "topic_article_rankings"."criteria_version" > 0
        AND "topic_article_rankings"."scored_at" IS NOT NULL
      ));