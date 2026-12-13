CREATE TABLE "extracted_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"type_key" text NOT NULL,
	"title" text NOT NULL,
	"details" jsonb NOT NULL,
	"original" jsonb NOT NULL,
	"warnings" text[] NOT NULL,
	"review_status" text DEFAULT 'pending' NOT NULL,
	"revision" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "extracted_items_job_id_id_key" UNIQUE("job_id","id"),
	CONSTRAINT "extracted_items_type_valid" CHECK ("extracted_items"."type_key" IN ('task', 'decision', 'agreement', 'problem', 'question', 'progress')),
	CONSTRAINT "extracted_items_review_status_valid" CHECK ("extracted_items"."review_status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "extracted_items_revision_valid" CHECK ("extracted_items"."revision" BETWEEN 1 AND 9007199254740991),
	CONSTRAINT "extracted_items_warnings_valid" CHECK ("extracted_items"."warnings" <@ ARRAY['missing_evidence', 'unclear_owner']::text[])
);
--> statement-breakpoint
CREATE TABLE "item_evidence" (
	"item_id" uuid NOT NULL,
	"segment_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	CONSTRAINT "item_evidence_item_id_segment_id_pk" PRIMARY KEY("item_id","segment_id")
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"action" text NOT NULL,
	"resulting_revision" bigint NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"reason" text,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "reviews_item_revision_key" UNIQUE("item_id","resulting_revision"),
	CONSTRAINT "reviews_action_valid" CHECK ("reviews"."action" IN ('edit', 'approve', 'reject')),
	CONSTRAINT "reviews_revision_valid" CHECK ("reviews"."resulting_revision" BETWEEN 2 AND 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "task_assignment_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "task_assignment_notifications_task_id_unique" UNIQUE("task_id")
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"source_item_id" uuid,
	"source_meeting_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"assignee_id" uuid,
	"due_at" timestamp with time zone,
	"priority" text,
	"status" text DEFAULT 'todo' NOT NULL,
	"revision" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "tasks_source_item_id_unique" UNIQUE("source_item_id"),
	CONSTRAINT "tasks_status_valid" CHECK ("tasks"."status" IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
	CONSTRAINT "tasks_revision_valid" CHECK ("tasks"."revision" BETWEEN 1 AND 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "transcript_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"start_ms" bigint NOT NULL,
	"end_ms" bigint NOT NULL,
	"speaker_name" text NOT NULL,
	"language_tag" text,
	"original_text" text NOT NULL,
	"text" text NOT NULL,
	"revision" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "transcript_segments_job_id_id_key" UNIQUE("job_id","id"),
	CONSTRAINT "transcript_segments_timing_valid" CHECK ("transcript_segments"."start_ms" >= 0 AND "transcript_segments"."end_ms" > "transcript_segments"."start_ms" AND "transcript_segments"."end_ms" <= 9007199254740991),
	CONSTRAINT "transcript_segments_revision_valid" CHECK ("transcript_segments"."revision" BETWEEN 1 AND 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_job_id_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_evidence" ADD CONSTRAINT "item_evidence_job_item_fk" FOREIGN KEY ("job_id","item_id") REFERENCES "public"."extracted_items"("job_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_evidence" ADD CONSTRAINT "item_evidence_job_segment_fk" FOREIGN KEY ("job_id","segment_id") REFERENCES "public"."transcript_segments"("job_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_item_id_extracted_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."extracted_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assignment_notifications" ADD CONSTRAINT "task_assignment_notifications_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assignment_notifications" ADD CONSTRAINT "task_assignment_notifications_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_source_item_id_extracted_items_id_fk" FOREIGN KEY ("source_item_id") REFERENCES "public"."extracted_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_source_meeting_id_meetings_id_fk" FOREIGN KEY ("source_meeting_id") REFERENCES "public"."meetings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_assignee_fk" FOREIGN KEY ("project_id","assignee_id") REFERENCES "public"."project_members"("project_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_job_session_fk" FOREIGN KEY ("job_id","session_id") REFERENCES "public"."job_input_sessions"("job_id","session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extracted_items_queue_idx" ON "extracted_items" USING btree ("job_id","review_status","id");--> statement-breakpoint
CREATE INDEX "item_evidence_segment_idx" ON "item_evidence" USING btree ("job_id","segment_id");--> statement-breakpoint
CREATE INDEX "task_assignment_recipient_idx" ON "task_assignment_notifications" USING btree ("recipient_id","created_at","id");--> statement-breakpoint
CREATE INDEX "tasks_project_status_idx" ON "tasks" USING btree ("project_id","status","id");--> statement-breakpoint
CREATE INDEX "transcript_segments_timeline_idx" ON "transcript_segments" USING btree ("job_id","start_ms","id");--> statement-breakpoint
CREATE FUNCTION "preserve_extracted_item_original"() RETURNS trigger AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.type_key IS DISTINCT FROM OLD.type_key OR NEW.original IS DISTINCT FROM OLD.original THEN
    RAISE EXCEPTION 'An extracted item keeps its identity and AI original' USING ERRCODE = '23000';
  END IF;
  IF OLD.review_status <> 'pending' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Decided extracted items are immutable' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "extracted_items_preserve_original"
  BEFORE UPDATE ON "extracted_items"
  FOR EACH ROW EXECUTE FUNCTION "preserve_extracted_item_original"();
--> statement-breakpoint
CREATE FUNCTION "protect_decided_item_evidence"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM 1 FROM extracted_items WHERE id = OLD.item_id AND review_status = 'pending' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Decided extracted items keep their evidence' USING ERRCODE = '23000';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM 1 FROM extracted_items WHERE id = NEW.item_id AND review_status = 'pending' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Decided extracted items keep their evidence' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "item_evidence_protect_decided"
  BEFORE INSERT OR UPDATE OR DELETE ON "item_evidence"
  FOR EACH ROW EXECUTE FUNCTION "protect_decided_item_evidence"();
--> statement-breakpoint
CREATE FUNCTION "protect_review_history"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Review history is append-only' USING ERRCODE = '23000';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "reviews_append_only"
  BEFORE UPDATE OR DELETE ON "reviews"
  FOR EACH ROW EXECUTE FUNCTION "protect_review_history"();
