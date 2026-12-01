-- На основе 001_init_ai_news_digest.sql. Транзакцией управляет Drizzle.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "articles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_url" text NOT NULL,
	"title" text NOT NULL,
	"publisher" text,
	"published_at" timestamp with time zone,
	"extracted_text" text,
	"structured_content" jsonb,
	"processing_status" text DEFAULT 'pending' NOT NULL,
	"last_error" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "articles_canonical_url_key" UNIQUE("canonical_url"),
	CONSTRAINT "articles_canonical_url_check" CHECK (btrim("articles"."canonical_url") <> ''),
	CONSTRAINT "articles_structured_content_check" CHECK (jsonb_typeof("articles"."structured_content") = 'object'),
	CONSTRAINT "articles_processing_status_check" CHECK ("articles"."processing_status" IN ('pending', 'processing', 'processed', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "event_articles" (
	"event_id" uuid NOT NULL,
	"article_id" uuid NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_articles_pkey" PRIMARY KEY("event_id","article_id")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"story_id" uuid,
	"title" text NOT NULL,
	"facts" jsonb NOT NULL,
	"embedding" vector,
	"summary_short" text,
	"summary_standard" text,
	"version" integer DEFAULT 1 NOT NULL,
	"summary_version" integer,
	"occurred_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_material_update_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_facts_check" CHECK (jsonb_typeof("events"."facts") = 'object'),
	CONSTRAINT "events_version_check" CHECK ("events"."version" > 0),
	CONSTRAINT "events_summary_version_check" CHECK ("events"."summary_version" BETWEEN 1 AND "events"."version"),
	CONSTRAINT "events_check" CHECK (("events"."summary_version" IS NULL AND "events"."summary_short" IS NULL AND "events"."summary_standard" IS NULL) OR ("events"."summary_version" IS NOT NULL AND "events"."summary_short" IS NOT NULL AND "events"."summary_standard" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_version" integer NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notification_deliveries_user_event_version_channel_key" UNIQUE("user_id","event_id","event_version","channel"),
	CONSTRAINT "notification_deliveries_event_version_check" CHECK ("notification_deliveries"."event_version" > 0),
	CONSTRAINT "notification_deliveries_channel_check" CHECK (btrim("notification_deliveries"."channel") <> ''),
	CONSTRAINT "notification_deliveries_status_check" CHECK ("notification_deliveries"."status" IN ('pending', 'sent', 'failed')),
	CONSTRAINT "notification_deliveries_attempt_count_check" CHECK ("notification_deliveries"."attempt_count" >= 0),
	CONSTRAINT "notification_deliveries_check" CHECK (("notification_deliveries"."status" = 'sent') = ("notification_deliveries"."sent_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "query_articles" (
	"search_query_id" uuid NOT NULL,
	"article_id" uuid NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "query_articles_pkey" PRIMARY KEY("search_query_id","article_id")
);
--> statement-breakpoint
CREATE TABLE "search_queries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"query_text" text NOT NULL,
	"normalized_query" text NOT NULL,
	"source_params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"next_poll_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_polled_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_http_status" smallint,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_queries_source_normalized_query_source_params_key" UNIQUE("source","normalized_query","source_params"),
	CONSTRAINT "search_queries_query_text_check" CHECK (btrim("search_queries"."query_text") <> ''),
	CONSTRAINT "search_queries_normalized_query_check" CHECK (btrim("search_queries"."normalized_query") <> ''),
	CONSTRAINT "search_queries_source_params_check" CHECK (jsonb_typeof("search_queries"."source_params") = 'object'),
	CONSTRAINT "search_queries_last_http_status_check" CHECK ("search_queries"."last_http_status" BETWEEN 100 AND 599),
	CONSTRAINT "search_queries_consecutive_failures_check" CHECK ("search_queries"."consecutive_failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"identifiers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"embedding" vector,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stories_identifiers_check" CHECK (jsonb_typeof("stories"."identifiers") = 'object')
);
--> statement-breakpoint
CREATE TABLE "topic_events" (
	"topic_id" uuid NOT NULL,
	"criteria_version" integer NOT NULL,
	"event_id" uuid NOT NULL,
	"event_version" integer NOT NULL,
	"is_match" boolean NOT NULL,
	"is_critical" boolean DEFAULT false NOT NULL,
	"matched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "topic_events_pkey" PRIMARY KEY("topic_id","criteria_version","event_id","event_version"),
	CONSTRAINT "topic_events_criteria_version_check" CHECK ("topic_events"."criteria_version" > 0),
	CONSTRAINT "topic_events_event_version_check" CHECK ("topic_events"."event_version" > 0),
	CONSTRAINT "topic_events_check" CHECK (NOT "topic_events"."is_critical" OR "topic_events"."is_match")
);
--> statement-breakpoint
CREATE TABLE "topic_search_queries" (
	"topic_id" uuid NOT NULL,
	"search_query_id" uuid NOT NULL,
	"priority" text NOT NULL,
	CONSTRAINT "topic_search_queries_pkey" PRIMARY KEY("topic_id","search_query_id"),
	CONSTRAINT "topic_search_queries_priority_check" CHECK ("topic_search_queries"."priority" IN ('core', 'supplemental'))
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic_text" text NOT NULL,
	"match_criteria" jsonb NOT NULL,
	"criteria_version" integer DEFAULT 1 NOT NULL,
	"embedding" vector,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "topics_topic_text_check" CHECK (btrim("topics"."topic_text") <> ''),
	CONSTRAINT "topics_match_criteria_check" CHECK (jsonb_typeof("topics"."match_criteria") = 'object'),
	CONSTRAINT "topics_criteria_version_check" CHECK ("topics"."criteria_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "user_topics" (
	"user_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"notifications_enabled" boolean DEFAULT false NOT NULL,
	"critical_only" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_topics_pkey" PRIMARY KEY("user_id","topic_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_issuer" text NOT NULL,
	"auth_subject" text NOT NULL,
	"email" text,
	"summary_length" text DEFAULT 'standard' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_auth_issuer_auth_subject_key" UNIQUE("auth_issuer","auth_subject"),
	CONSTRAINT "users_summary_length_check" CHECK ("users"."summary_length" IN ('short', 'standard'))
);
--> statement-breakpoint
ALTER TABLE "event_articles" ADD CONSTRAINT "event_articles_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_articles" ADD CONSTRAINT "event_articles_article_id_fkey" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_story_id_fkey" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_articles" ADD CONSTRAINT "query_articles_search_query_id_fkey" FOREIGN KEY ("search_query_id") REFERENCES "public"."search_queries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_articles" ADD CONSTRAINT "query_articles_article_id_fkey" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_events" ADD CONSTRAINT "topic_events_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_events" ADD CONSTRAINT "topic_events_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_search_queries" ADD CONSTRAINT "topic_search_queries_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_search_queries" ADD CONSTRAINT "topic_search_queries_search_query_id_fkey" FOREIGN KEY ("search_query_id") REFERENCES "public"."search_queries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_topics" ADD CONSTRAINT "user_topics_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_topics" ADD CONSTRAINT "user_topics_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_articles_article_idx" ON "event_articles" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "events_story_timeline_idx" ON "events" USING btree ("story_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "events_recent_idx" ON "events" USING btree ("last_material_update_at" DESC NULLS FIRST,"id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_event_idx" ON "notification_deliveries" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_idx" ON "notification_deliveries" USING btree ("next_attempt_at") WHERE "notification_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "query_articles_article_idx" ON "query_articles" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "search_queries_source_due_idx" ON "search_queries" USING btree ("source","next_poll_at");--> statement-breakpoint
CREATE INDEX "stories_identifiers_idx" ON "stories" USING gin ("identifiers");--> statement-breakpoint
CREATE INDEX "topic_events_event_idx" ON "topic_events" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "topic_events_feed_idx" ON "topic_events" USING btree ("topic_id","criteria_version","event_id","event_version") WHERE "topic_events"."is_match";--> statement-breakpoint
CREATE INDEX "topic_search_queries_query_idx" ON "topic_search_queries" USING btree ("search_query_id");--> statement-breakpoint
CREATE INDEX "user_topics_topic_idx" ON "user_topics" USING btree ("topic_id");
