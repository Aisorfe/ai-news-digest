CREATE TABLE "topic_article_rankings" (
	"topic_id" uuid NOT NULL,
	"article_id" uuid NOT NULL,
	"selected" boolean NOT NULL,
	CONSTRAINT "topic_article_rankings_topic_id_article_id_pk" PRIMARY KEY("topic_id","article_id")
);
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "next_article_ranking_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD CONSTRAINT "topic_article_rankings_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_article_rankings" ADD CONSTRAINT "topic_article_rankings_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "topic_article_rankings_selected_article_idx" ON "topic_article_rankings" USING btree ("article_id") WHERE "topic_article_rankings"."selected";