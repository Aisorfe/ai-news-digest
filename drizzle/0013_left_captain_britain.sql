ALTER TABLE "topics" ADD COLUMN "generation_status" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "generation_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "generation_available_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "generation_token" uuid;--> statement-breakpoint
CREATE INDEX "topics_generation_queue_idx" ON "topics" USING btree ("generation_available_at") WHERE "topics"."generation_status" IN ('pending', 'processing');--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_generation_status_check" CHECK ("topics"."generation_status" IN ('pending', 'processing', 'ready', 'failed'));--> statement-breakpoint
UPDATE "topics" SET "next_article_ranking_at" = now();
