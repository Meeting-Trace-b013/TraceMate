-- Account recording consent lifecycle (ADR 037, FEAT-02 and FEAT-03, server
-- part). It adds two columns and replaces one trigger function. It drops no
-- column and rewrites no row: `consent_records` is append-only and the new
-- column takes its default without an update, so every stored record reads
-- `participant`, the source it really had.
ALTER TABLE "consent_records" ADD COLUMN "source" text DEFAULT 'participant' NOT NULL;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_source_valid" CHECK ("consent_records"."source" IN ('participant', 'account'));--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "continues_session_id" uuid;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_id_participant_unique" UNIQUE("id","participant_id");--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_continues_fk" FOREIGN KEY ("continues_session_id","participant_id") REFERENCES "public"."recording_sessions"("id","participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_continues_other" CHECK ("recording_sessions"."continues_session_id" IS NULL OR "recording_sessions"."continues_session_id" <> "recording_sessions"."id");--> statement-breakpoint
-- R12 as amended by ADR 037. Audio recorded before a withdrawal is kept and
-- processed, so a line is no longer refused because its participant withdrew.
-- It is refused when its session is quarantined. Nothing captured after a
-- withdrawal can reach a job: the upload window refuses it before it is stored.
-- Everything else in the function is unchanged from migration 0011.
CREATE OR REPLACE FUNCTION "transcript_segment_guard"() RETURNS trigger AS $$
DECLARE
  job record;
  source record;
  speaker uuid;
  recording text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.job_id <> OLD.job_id OR NEW.session_id <> OLD.session_id
      OR NEW.line_number <> OLD.line_number OR NEW.start_ms <> OLD.start_ms OR NEW.end_ms <> OLD.end_ms
      OR NEW.clock_uncertainty_ms <> OLD.clock_uncertainty_ms
      OR NEW.media_start_ms IS DISTINCT FROM OLD.media_start_ms OR NEW.media_end_ms IS DISTINCT FROM OLD.media_end_ms
      OR NEW.speaker_name <> OLD.speaker_name OR NEW.language_tag IS DISTINCT FROM OLD.language_tag
      OR NEW.original_text <> OLD.original_text OR NEW.quality_flags <> OLD.quality_flags
      OR NEW.duplicate_of_line IS DISTINCT FROM OLD.duplicate_of_line
      OR NEW.published_epoch IS DISTINCT FROM OLD.published_epoch
      OR NEW.source_segment_id IS DISTINCT FROM OLD.source_segment_id THEN
      RAISE EXCEPTION 'A transcript line keeps its job, source, timing, speaker and original text' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    SELECT transcript_sealed_at INTO job FROM "processing_jobs" WHERE id = OLD.job_id FOR SHARE;
    IF job.transcript_sealed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A sealed transcript is fixed' USING ERRCODE = '23000';
    END IF;
    RETURN OLD;
  END IF;

  SELECT lease_epoch, previous_job_id, transcript_sealed_at INTO job
    FROM "processing_jobs" WHERE id = NEW.job_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW; -- the foreign key refuses the line
  END IF;
  IF job.transcript_sealed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A sealed transcript is fixed' USING ERRCODE = '23000';
  END IF;
  IF NEW.published_epoch IS NOT NULL AND NEW.published_epoch <> job.lease_epoch THEN
    RAISE EXCEPTION 'A transcript line needs the current fencing token' USING ERRCODE = '23000';
  END IF;
  IF NEW.source_segment_id IS NOT NULL THEN
    SELECT s.*, p.transcript_sealed_at AS source_sealed_at INTO source
      FROM "transcript_segments" s JOIN "processing_jobs" p ON p.id = s.job_id
      WHERE s.id = NEW.source_segment_id;
    IF NOT FOUND OR source.job_id IS DISTINCT FROM job.previous_job_id OR source.source_sealed_at IS NULL
      OR source.session_id <> NEW.session_id OR source.line_number <> NEW.line_number
      OR source.start_ms <> NEW.start_ms OR source.end_ms <> NEW.end_ms
      OR source.clock_uncertainty_ms <> NEW.clock_uncertainty_ms
      OR source.media_start_ms IS DISTINCT FROM NEW.media_start_ms OR source.media_end_ms IS DISTINCT FROM NEW.media_end_ms
      OR source.speaker_name <> NEW.speaker_name OR source.language_tag IS DISTINCT FROM NEW.language_tag
      OR source.original_text <> NEW.original_text OR source.quality_flags <> NEW.quality_flags
      OR source.duplicate_of_line IS DISTINCT FROM NEW.duplicate_of_line THEN
      RAISE EXCEPTION 'A rerun copies a sealed line of the job it replaced unchanged' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;

  SELECT participant_id INTO speaker FROM "job_input_sessions"
    WHERE job_id = NEW.job_id AND session_id = NEW.session_id;
  IF NOT FOUND THEN
    RETURN NEW; -- the foreign key refuses the line
  END IF;
  -- The participant lock still orders a line against a withdrawal made in the
  -- meeting (the participant route, until it is retired), which quarantines
  -- under that lock. A line whose participant cannot be found is refused.
  PERFORM 1 FROM "participants" WHERE id = speaker FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A transcript line needs an unquarantined session' USING ERRCODE = '23000';
  END IF;
  SELECT status INTO recording FROM "recording_sessions" WHERE id = NEW.session_id;
  IF recording IS NULL OR recording = 'quarantined' THEN
    RAISE EXCEPTION 'A transcript line needs an unquarantined session' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
