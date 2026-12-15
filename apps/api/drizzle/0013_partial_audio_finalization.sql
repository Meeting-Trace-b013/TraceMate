ALTER TABLE "processing_jobs" DROP CONSTRAINT "processing_jobs_rerun_valid";--> statement-breakpoint
ALTER TABLE "job_input_sessions" ALTER COLUMN "expected_chunk_count" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "job_input_sessions" ADD COLUMN "missing_sequence_ranges" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "job_input_sessions" ADD COLUMN "missing_intervals" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "partial_inputs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_partial_inputs_valid" CHECK (jsonb_typeof("processing_jobs"."partial_inputs") = 'array'
        AND (jsonb_array_length("processing_jobs"."partial_inputs") = 0 OR "processing_jobs"."input_coverage" = 'partial'));--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_rerun_valid" CHECK (("processing_jobs"."previous_job_id" IS NULL) = ("processing_jobs"."rerun_mode" IS NULL)
        AND ("processing_jobs"."rerun_mode" IS NULL OR "processing_jobs"."rerun_mode" IN ('resume_from_checkpoint', 'from_start', 'analysis_only', 'include_late_audio')));--> statement-breakpoint
-- Hand-written part (FIX-04). The generated part above only adds columns, a
-- check and a widened rerun mode, and lets a frozen session have no count (a
-- session processed before it was sealed). Nothing is dropped and existing
-- rows keep their values: their new columns are empty lists.
--
-- A job's partial sessions are frozen with it, like its meeting and rerun
-- link, so a late upload or any later write cannot change what it reports.
-- The job_input_sessions rows already refuse every update and delete (0007).
CREATE OR REPLACE FUNCTION "processing_job_identity_is_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.meeting_id <> OLD.meeting_id OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at
    OR NEW.previous_job_id IS DISTINCT FROM OLD.previous_job_id OR NEW.rerun_mode IS DISTINCT FROM OLD.rerun_mode THEN
    RAISE EXCEPTION 'A processing job keeps its meeting, requester, creation time and rerun link' USING ERRCODE = '23000';
  END IF;
  IF NEW.partial_inputs IS DISTINCT FROM OLD.partial_inputs THEN
    RAISE EXCEPTION 'A processing job keeps the partial inputs it was frozen with' USING ERRCODE = '23000';
  END IF;
  IF NEW.lease_epoch < OLD.lease_epoch THEN
    RAISE EXCEPTION 'A fencing token never decreases' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
