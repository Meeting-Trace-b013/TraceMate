-- Results schema hardening (ADR 033, maintainer rules R10 to R12). This
-- migration only replaces two trigger functions and adds one trigger. It drops
-- no column and rewrites no row. Every refusal is 23000, like the 0010 guards.
--
-- The release before this one wrote no transcript line outside test fixtures,
-- so no stored row can break the new rules. The upgrade checks that anyway and
-- stops rather than leave a row the new triggers would refuse.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "transcript_segments" d
      JOIN "transcript_segments" k ON k.job_id = d.job_id AND k.line_number = d.duplicate_of_line
      WHERE k.duplicate_of_line IS NOT NULL) THEN
    RAISE EXCEPTION 'A stored suppressed line points to another suppressed line' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM "item_evidence" e
      JOIN "transcript_segments" s ON s.job_id = e.job_id AND s.id = e.segment_id
      WHERE s.duplicate_of_line IS NOT NULL) THEN
    RAISE EXCEPTION 'Stored item evidence cites a suppressed duplicate line' USING ERRCODE = '23000';
  END IF;
END;
$$;--> statement-breakpoint
-- R12. A line that is not a rerun copy is accepted only while its participant
-- passes the predicate of the checked audio read (ADR 030 D4): current consent
-- granted and the recording session not quarantined. The participant row is
-- read FOR SHARE after the job row. A withdrawal holds it FOR UPDATE and never
-- locks a job, so the two serialize without a cycle: a line stored before the
-- withdrawal commits is earlier and stays (D5), and a line offered after it is
-- refused. No worker timestamp is involved, and a line whose participant
-- cannot be found is refused (fail closed). A rerun copy repeats a line that
-- was sealed earlier, so it keeps D5's earlier-derived standing. Corrections
-- (UPDATE of text and revision) are not new derivations and stay allowed.
CREATE OR REPLACE FUNCTION "transcript_segment_guard"() RETURNS trigger AS $$
DECLARE
  job record;
  source record;
  speaker uuid;
  consent text;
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
  SELECT consent_state INTO consent FROM "participants" WHERE id = speaker FOR SHARE;
  SELECT status INTO recording FROM "recording_sessions" WHERE id = NEW.session_id;
  IF consent IS DISTINCT FROM 'granted' OR recording IS NULL OR recording = 'quarantined' THEN
    RAISE EXCEPTION 'A transcript line needs current recording consent and an unquarantined session' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
-- R10. At the seal every suppressed line points to a stored line of the same
-- job that is itself not suppressed. Every target is canonical, so no chain
-- and therefore no cycle can be sealed. The self-reference CHECK stays.
CREATE OR REPLACE FUNCTION "processing_job_transcript_seal"() RETURNS trigger AS $$
BEGIN
  IF OLD.transcript_sealed_at IS NOT NULL THEN
    IF NEW.transcript_sealed_at IS DISTINCT FROM OLD.transcript_sealed_at
      OR NEW.transcript_line_count IS DISTINCT FROM OLD.transcript_line_count THEN
      RAISE EXCEPTION 'A sealed transcript stays sealed' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.transcript_sealed_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF (SELECT count(*) FROM "transcript_segments" WHERE job_id = NEW.id) <> NEW.transcript_line_count THEN
    RAISE EXCEPTION 'The sealed line count must match the stored lines' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM "transcript_segments" WHERE job_id = NEW.id
      AND source_segment_id IS NULL AND published_epoch IS DISTINCT FROM NEW.lease_epoch) THEN
    RAISE EXCEPTION 'Only lines of the current claim or a rerun copy can be sealed' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM (SELECT start_ms, lag(start_ms) OVER (ORDER BY line_number) AS previous_start
      FROM "transcript_segments" WHERE job_id = NEW.id) AS ordered
      WHERE ordered.previous_start > ordered.start_ms) THEN
    RAISE EXCEPTION 'Transcript lines must be numbered in timeline order' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM "transcript_segments" d WHERE d.job_id = NEW.id AND d.duplicate_of_line IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "transcript_segments" k
        WHERE k.job_id = d.job_id AND k.line_number = d.duplicate_of_line)) THEN
    RAISE EXCEPTION 'A suppressed line must point to a stored line' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM "transcript_segments" d JOIN "transcript_segments" k
      ON k.job_id = d.job_id AND k.line_number = d.duplicate_of_line
      WHERE d.job_id = NEW.id AND k.duplicate_of_line IS NOT NULL) THEN
    RAISE EXCEPTION 'A suppressed line must point to a line that is not suppressed' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
-- R11. The review API refuses a suppressed line as evidence with its normal
-- 422 invalid_evidence. This trigger is the backstop the API never reaches.
-- A line never gains or loses its duplicate reference (transcript guard), so
-- checking the cited line once, when evidence is written, is enough.
CREATE FUNCTION "item_evidence_canonical_line"() RETURNS trigger AS $$
DECLARE
  duplicate integer;
BEGIN
  SELECT duplicate_of_line INTO duplicate FROM "transcript_segments"
    WHERE job_id = NEW.job_id AND id = NEW.segment_id;
  IF duplicate IS NOT NULL THEN
    RAISE EXCEPTION 'Evidence cannot cite a suppressed duplicate line' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "item_evidence_canonical_line" BEFORE INSERT OR UPDATE ON "item_evidence"
FOR EACH ROW EXECUTE FUNCTION "item_evidence_canonical_line"();
