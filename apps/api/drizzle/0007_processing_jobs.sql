CREATE TABLE "job_input_sessions" (
	"job_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"clock_uncertainty_ms" bigint NOT NULL,
	"expected_chunk_count" bigint NOT NULL,
	"capture_gaps" jsonb NOT NULL,
	"clock_samples" jsonb NOT NULL,
	CONSTRAINT "job_input_sessions_job_id_session_id_pk" PRIMARY KEY("job_id","session_id")
);
--> statement-breakpoint
CREATE TABLE "job_inputs" (
	"job_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"start_offset_ms" bigint NOT NULL,
	"duration_ms" integer NOT NULL,
	"byte_length" integer NOT NULL,
	"sha256" text NOT NULL,
	CONSTRAINT "job_inputs_job_id_session_id_sequence_pk" PRIMARY KEY("job_id","session_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"input_coverage" text DEFAULT 'complete' NOT NULL,
	"omissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"progress_percent" smallint DEFAULT 0,
	"current_stage" text,
	"stage_checkpoints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"error_stage" text,
	"error_code" text,
	"error_message" text,
	"internal_withdrawals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "processing_jobs_status_valid" CHECK ("processing_jobs"."status" IN ('queued', 'preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating', 'succeeded', 'failed', 'cancelled')),
	CONSTRAINT "processing_jobs_coverage_valid" CHECK ("processing_jobs"."input_coverage" IN ('complete', 'partial')),
	CONSTRAINT "processing_jobs_stage_valid" CHECK ("processing_jobs"."current_stage" IS NULL OR "processing_jobs"."current_stage" IN ('preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating')),
	CONSTRAINT "processing_jobs_stage_matches_status" CHECK ("processing_jobs"."status" NOT IN ('preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating')
        OR "processing_jobs"."current_stage" IS NOT DISTINCT FROM "processing_jobs"."status"),
	CONSTRAINT "processing_jobs_progress_range" CHECK ("processing_jobs"."progress_percent" IS NULL OR "processing_jobs"."progress_percent" BETWEEN 0 AND 100),
	CONSTRAINT "processing_jobs_attempts_range" CHECK ("processing_jobs"."attempt_count" >= 0),
	CONSTRAINT "processing_jobs_lease_pair" CHECK (("processing_jobs"."lease_owner" IS NULL) = ("processing_jobs"."lease_until" IS NULL)),
	CONSTRAINT "processing_jobs_error_valid" CHECK (("processing_jobs"."status" = 'failed') = ("processing_jobs"."error_code" IS NOT NULL)
        AND ("processing_jobs"."error_code" IS NULL) = ("processing_jobs"."error_stage" IS NULL)
        AND ("processing_jobs"."error_code" IS NULL) = ("processing_jobs"."error_message" IS NULL)
        AND ("processing_jobs"."error_code" IS NULL OR ("processing_jobs"."error_code" ~ '^[a-z][a-z0-9_]{0,63}$'
          AND char_length("processing_jobs"."error_message") BETWEEN 1 AND 500))),
	CONSTRAINT "processing_jobs_checkpoints_size" CHECK (pg_column_size("processing_jobs"."stage_checkpoints") <= 1048576)
);
--> statement-breakpoint
ALTER TABLE "recording_sessions" DROP CONSTRAINT "recording_sessions_status_valid";--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "expected_chunk_count" bigint;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "capture_gaps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "clock_samples" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "job_input_sessions" ADD CONSTRAINT "job_input_sessions_job_id_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_input_sessions" ADD CONSTRAINT "job_input_sessions_session_id_recording_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."recording_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_input_sessions" ADD CONSTRAINT "job_input_sessions_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_job_id_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_audio_chunk_fk" FOREIGN KEY ("session_id","sequence") REFERENCES "public"."audio_chunks"("session_id","sequence") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_job_session_fk" FOREIGN KEY ("job_id","session_id") REFERENCES "public"."job_input_sessions"("job_id","session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_input_sessions_session_idx" ON "job_input_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "job_inputs_session_idx" ON "job_inputs" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "processing_jobs_one_active_per_meeting" ON "processing_jobs" USING btree ("meeting_id") WHERE "processing_jobs"."status" NOT IN ('succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE INDEX "processing_jobs_status_lease_idx" ON "processing_jobs" USING btree ("status","lease_until");--> statement-breakpoint
CREATE INDEX "processing_jobs_meeting_created_idx" ON "processing_jobs" USING btree ("meeting_id","created_at","id");--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_manifest_valid" CHECK (("recording_sessions"."status" <> 'finalized' OR "recording_sessions"."expected_chunk_count" IS NOT NULL)
        AND ("recording_sessions"."status" <> 'open' OR "recording_sessions"."expected_chunk_count" IS NULL)
        AND ("recording_sessions"."expected_chunk_count" IS NULL OR "recording_sessions"."expected_chunk_count" BETWEEN 0 AND 9007199254740991));--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_status_valid" CHECK ("recording_sessions"."status" IN ('open', 'finalized', 'quarantined'));--> statement-breakpoint
-- Hand-written guards (the generated part above cannot express triggers).
-- The frozen input snapshot is immutable: it can be inserted only in the
-- transaction that creates its job, and never updated or deleted.
CREATE FUNCTION "reject_job_input_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Frozen processing inputs are immutable' USING ERRCODE = '23000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "job_input_sessions_immutable" BEFORE UPDATE OR DELETE ON "job_input_sessions"
FOR EACH ROW EXECUTE FUNCTION "reject_job_input_change"();--> statement-breakpoint
CREATE TRIGGER "job_inputs_immutable" BEFORE UPDATE OR DELETE ON "job_inputs"
FOR EACH ROW EXECUTE FUNCTION "reject_job_input_change"();--> statement-breakpoint
CREATE FUNCTION "job_input_only_with_new_job"() RETURNS trigger AS $$
DECLARE
  job_xmin bigint;
  job_meeting uuid;
  session_meeting uuid;
BEGIN
  SELECT xmin::text::bigint, meeting_id INTO job_xmin, job_meeting
    FROM "processing_jobs" WHERE id = NEW.job_id;
  IF job_xmin IS NULL OR job_xmin <> txid_current() % 4294967296 THEN
    RAISE EXCEPTION 'Processing inputs can only be added when the job is created' USING ERRCODE = '23000';
  END IF;
  IF TG_TABLE_NAME = 'job_input_sessions' THEN
    SELECT p.meeting_id INTO session_meeting
      FROM "recording_sessions" s JOIN "participants" p ON p.id = s.participant_id
      WHERE s.id = NEW.session_id AND p.id = NEW.participant_id;
    IF session_meeting IS DISTINCT FROM job_meeting THEN
      RAISE EXCEPTION 'A processing input must belong to the job''s meeting' USING ERRCODE = '23000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "job_input_sessions_with_new_job" BEFORE INSERT ON "job_input_sessions"
FOR EACH ROW EXECUTE FUNCTION "job_input_only_with_new_job"();--> statement-breakpoint
CREATE TRIGGER "job_inputs_with_new_job" BEFORE INSERT ON "job_inputs"
FOR EACH ROW EXECUTE FUNCTION "job_input_only_with_new_job"();--> statement-breakpoint
-- An accepted job has at least one usable chunk.
CREATE FUNCTION "job_requires_input"() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "job_inputs" WHERE job_id = NEW.id) THEN
    RAISE EXCEPTION 'A processing job needs at least one frozen chunk' USING ERRCODE = '23000';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "processing_jobs_require_input" AFTER INSERT ON "processing_jobs"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "job_requires_input"();--> statement-breakpoint
CREATE FUNCTION "processing_job_identity_is_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.meeting_id <> OLD.meeting_id OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A processing job keeps its meeting, requester and creation time' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "processing_jobs_identity_is_immutable" BEFORE UPDATE ON "processing_jobs"
FOR EACH ROW EXECUTE FUNCTION "processing_job_identity_is_immutable"();
