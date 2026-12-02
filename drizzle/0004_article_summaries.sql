ALTER TABLE "articles" RENAME COLUMN "llm_summary" TO "summary_standard";--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "summary_short" text;