CREATE TABLE "inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "match_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"vacancy_id" uuid NOT NULL,
	"application_id" uuid,
	"status" text NOT NULL,
	"failure_code" text,
	"vacancy_version" integer,
	"profile_version" integer,
	"prompt_version" integer NOT NULL,
	"format_version" integer NOT NULL,
	"model" text NOT NULL,
	"effort" text NOT NULL,
	"llm_job_id" text,
	"answer" jsonb,
	"result" jsonb,
	"group" text,
	"fit" text,
	"score" real,
	"base_cv_covers_musts" boolean,
	"reused_from" uuid,
	"allow_reuse" boolean NOT NULL,
	"origin" text NOT NULL,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"exchange" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "match_runs_user_vacancy_idx" ON "match_runs" USING btree ("user_id","vacancy_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "match_runs_active_idx" ON "match_runs" USING btree ("user_id","vacancy_id") WHERE "match_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "outbox" USING btree ("available_at","created_at") WHERE "outbox"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "outbox_published_idx" ON "outbox" USING btree ("published_at") WHERE "outbox"."status" = 'published';