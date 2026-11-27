ALTER TABLE "cvs" ADD COLUMN "vacancy_prompt_version" integer;--> statement-breakpoint
ALTER TABLE "cvs" ADD COLUMN "vacancy_format_version" integer;--> statement-breakpoint
ALTER TABLE "match_runs" ADD COLUMN "vacancy_prompt_version" integer;--> statement-breakpoint
ALTER TABLE "match_runs" ADD COLUMN "vacancy_format_version" integer;--> statement-breakpoint
ALTER TABLE "packs" ADD COLUMN "vacancy_prompt_version" integer;--> statement-breakpoint
ALTER TABLE "packs" ADD COLUMN "vacancy_format_version" integer;