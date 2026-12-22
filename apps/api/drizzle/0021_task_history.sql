-- FR-016 and FR-030 (2026-12-22): task history and who created each task.
-- Additive only. task_changes is append-only; existing tasks keep their rows,
-- get created_at = the time of this migration and a null created_by. Priority
-- is Low, Medium or High; no task existed with another value when this was
-- written, and the check refuses any other value from now on.
CREATE TABLE "task_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"note" text,
	"changes" jsonb NOT NULL,
	CONSTRAINT "task_changes_changes_valid" CHECK (jsonb_typeof("task_changes"."changes") = 'object' AND "task_changes"."changes" <> '{}'::jsonb)
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "task_changes" ADD CONSTRAINT "task_changes_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_changes" ADD CONSTRAINT "task_changes_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_changes_task_idx" ON "task_changes" USING btree ("task_id","recorded_at","id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_priority_valid" CHECK ("tasks"."priority" IS NULL OR "tasks"."priority" IN ('low', 'medium', 'high'));