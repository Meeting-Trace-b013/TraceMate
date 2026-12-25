CREATE TABLE "audio_purge_queue" (
	"storage_key" uuid PRIMARY KEY NOT NULL,
	"queued_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deleted_resources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"deletion_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_user_id" uuid,
	CONSTRAINT "deleted_resources_kind_valid" CHECK ("deleted_resources"."kind" IN ('meeting', 'participant', 'recording_session', 'processing_job', 'extracted_item'))
);
--> statement-breakpoint
CREATE TABLE "deletion_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"row_counts" jsonb NOT NULL,
	CONSTRAINT "deletion_log_kind_valid" CHECK ("deletion_log"."kind" IN ('meeting', 'project')),
	CONSTRAINT "deletion_log_row_counts_valid" CHECK (jsonb_typeof("deletion_log"."row_counts") = 'object')
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "source_meeting_deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deleted_resources" ADD CONSTRAINT "deleted_resources_deletion_id_deletion_log_id_fk" FOREIGN KEY ("deletion_id") REFERENCES "public"."deletion_log"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deletion_log" ADD CONSTRAINT "deletion_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deleted_resources_deletion_idx" ON "deleted_resources" USING btree ("deletion_id");--> statement-breakpoint
CREATE INDEX "deletion_log_target_idx" ON "deletion_log" USING btree ("target_id");--> statement-breakpoint
-- Meeting deletion (FR-048, ADR 043). Each guard below refused every DELETE.
-- It is split in two: the INSERT and UPDATE trigger is unchanged, and the
-- DELETE trigger is skipped only inside a purge transaction, which sets
-- tracemate.purge with SET LOCAL. An UPDATE is refused during a purge too, and
-- a DELETE outside one is refused exactly as before. The setting is a guard
-- against an application mistake, not a security boundary: only the API's own
-- database role writes these tables.
DROP TRIGGER "consent_record_immutable" ON "consent_records";--> statement-breakpoint
CREATE TRIGGER "consent_record_immutable" BEFORE UPDATE ON "consent_records"
  FOR EACH ROW EXECUTE FUNCTION "reject_consent_history_change"();--> statement-breakpoint
CREATE TRIGGER "consent_record_immutable_delete" BEFORE DELETE ON "consent_records"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "reject_consent_history_change"();--> statement-breakpoint
DROP TRIGGER "extracted_items_guard" ON "extracted_items";--> statement-breakpoint
CREATE TRIGGER "extracted_items_guard" BEFORE INSERT OR UPDATE ON "extracted_items"
  FOR EACH ROW EXECUTE FUNCTION "extracted_item_guard"();--> statement-breakpoint
CREATE TRIGGER "extracted_items_guard_delete" BEFORE DELETE ON "extracted_items"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "extracted_item_guard"();--> statement-breakpoint
DROP TRIGGER "item_evidence_protect_decided" ON "item_evidence";--> statement-breakpoint
CREATE TRIGGER "item_evidence_protect_decided" BEFORE INSERT OR UPDATE ON "item_evidence"
  FOR EACH ROW EXECUTE FUNCTION "protect_decided_item_evidence"();--> statement-breakpoint
CREATE TRIGGER "item_evidence_protect_decided_delete" BEFORE DELETE ON "item_evidence"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "protect_decided_item_evidence"();--> statement-breakpoint
DROP TRIGGER "job_input_sessions_immutable" ON "job_input_sessions";--> statement-breakpoint
CREATE TRIGGER "job_input_sessions_immutable" BEFORE UPDATE ON "job_input_sessions"
  FOR EACH ROW EXECUTE FUNCTION "reject_job_input_change"();--> statement-breakpoint
CREATE TRIGGER "job_input_sessions_immutable_delete" BEFORE DELETE ON "job_input_sessions"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "reject_job_input_change"();--> statement-breakpoint
DROP TRIGGER "job_inputs_immutable" ON "job_inputs";--> statement-breakpoint
CREATE TRIGGER "job_inputs_immutable" BEFORE UPDATE ON "job_inputs"
  FOR EACH ROW EXECUTE FUNCTION "reject_job_input_change"();--> statement-breakpoint
CREATE TRIGGER "job_inputs_immutable_delete" BEFORE DELETE ON "job_inputs"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "reject_job_input_change"();--> statement-breakpoint
DROP TRIGGER "meeting_summaries_guard" ON "meeting_summaries";--> statement-breakpoint
CREATE TRIGGER "meeting_summaries_guard" BEFORE INSERT OR UPDATE ON "meeting_summaries"
  FOR EACH ROW EXECUTE FUNCTION "meeting_summary_guard"();--> statement-breakpoint
CREATE TRIGGER "meeting_summaries_guard_delete" BEFORE DELETE ON "meeting_summaries"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "meeting_summary_guard"();--> statement-breakpoint
DROP TRIGGER "reviews_append_only" ON "reviews";--> statement-breakpoint
CREATE TRIGGER "reviews_append_only" BEFORE UPDATE ON "reviews"
  FOR EACH ROW EXECUTE FUNCTION "protect_review_history"();--> statement-breakpoint
CREATE TRIGGER "reviews_append_only_delete" BEFORE DELETE ON "reviews"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "protect_review_history"();--> statement-breakpoint
DROP TRIGGER "summary_entries_guard" ON "summary_entries";--> statement-breakpoint
CREATE TRIGGER "summary_entries_guard" BEFORE INSERT OR UPDATE ON "summary_entries"
  FOR EACH ROW EXECUTE FUNCTION "summary_part_guard"();--> statement-breakpoint
CREATE TRIGGER "summary_entries_guard_delete" BEFORE DELETE ON "summary_entries"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "summary_part_guard"();--> statement-breakpoint
DROP TRIGGER "summary_evidence_guard" ON "summary_evidence";--> statement-breakpoint
CREATE TRIGGER "summary_evidence_guard" BEFORE INSERT OR UPDATE ON "summary_evidence"
  FOR EACH ROW EXECUTE FUNCTION "summary_part_guard"();--> statement-breakpoint
CREATE TRIGGER "summary_evidence_guard_delete" BEFORE DELETE ON "summary_evidence"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "summary_part_guard"();--> statement-breakpoint
DROP TRIGGER "task_source_items_guard" ON "task_source_items";--> statement-breakpoint
CREATE TRIGGER "task_source_items_guard" BEFORE INSERT OR UPDATE ON "task_source_items"
  FOR EACH ROW EXECUTE FUNCTION "task_source_item_guard"();--> statement-breakpoint
CREATE TRIGGER "task_source_items_guard_delete" BEFORE DELETE ON "task_source_items"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "task_source_item_guard"();--> statement-breakpoint
DROP TRIGGER "transcript_segments_guard" ON "transcript_segments";--> statement-breakpoint
CREATE TRIGGER "transcript_segments_guard" BEFORE INSERT OR UPDATE ON "transcript_segments"
  FOR EACH ROW EXECUTE FUNCTION "transcript_segment_guard"();--> statement-breakpoint
CREATE TRIGGER "transcript_segments_guard_delete" BEFORE DELETE ON "transcript_segments"
  FOR EACH ROW WHEN (current_setting('tracemate.purge', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION "transcript_segment_guard"();
--> statement-breakpoint
-- The deletion record itself is kept: it is never changed or removed.
CREATE FUNCTION "reject_deletion_record_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Deletion records are append-only' USING ERRCODE = '23000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "deletion_log_append_only" BEFORE UPDATE OR DELETE ON "deletion_log"
  FOR EACH ROW EXECUTE FUNCTION "reject_deletion_record_change"();--> statement-breakpoint
CREATE TRIGGER "deleted_resources_append_only" BEFORE UPDATE OR DELETE ON "deleted_resources"
  FOR EACH ROW EXECUTE FUNCTION "reject_deletion_record_change"();
