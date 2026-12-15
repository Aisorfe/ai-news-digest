CREATE TABLE "llm_usage" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "llm_usage_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"requested_at" timestamp with time zone NOT NULL,
	"stage" text NOT NULL,
	"model" text,
	"prompt_tokens" bigint,
	"completion_tokens" bigint,
	"total_tokens" bigint,
	CONSTRAINT "llm_usage_stage_check" CHECK ("llm_usage"."stage" IN ('ranking', 'summarization'))
);
--> statement-breakpoint
CREATE INDEX "llm_usage_requested_at_idx" ON "llm_usage" USING btree ("requested_at");