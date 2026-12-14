CREATE TABLE "meeting_summaries" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"overview" text NOT NULL,
	"language_tag" text NOT NULL,
	"published_epoch" bigint,
	"source_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"sealed_at" timestamp with time zone,
	CONSTRAINT "meeting_summaries_language_valid" CHECK (char_length("meeting_summaries"."language_tag") >= 1),
	CONSTRAINT "meeting_summaries_provenance_valid" CHECK (("meeting_summaries"."published_epoch" IS NULL) <> ("meeting_summaries"."source_job_id" IS NULL)
        AND ("meeting_summaries"."published_epoch" IS NULL OR "meeting_summaries"."published_epoch" >= 1))
);
--> statement-breakpoint
CREATE TABLE "summary_entries" (
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"title" text,
	"body" text NOT NULL,
	CONSTRAINT "summary_entries_job_id_kind_position_pk" PRIMARY KEY("job_id","kind","position"),
	CONSTRAINT "summary_entries_kind_valid" CHECK ("summary_entries"."kind" IN ('topic', 'next_step')),
	CONSTRAINT "summary_entries_position_valid" CHECK ("summary_entries"."position" >= 1),
	CONSTRAINT "summary_entries_text_valid" CHECK (("summary_entries"."kind" = 'topic' AND "summary_entries"."title" IS NOT NULL AND char_length("summary_entries"."title") >= 1)
        OR ("summary_entries"."kind" = 'next_step' AND "summary_entries"."title" IS NULL AND char_length("summary_entries"."body") >= 1))
);
--> statement-breakpoint
CREATE TABLE "summary_evidence" (
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"segment_id" uuid NOT NULL,
	CONSTRAINT "summary_evidence_job_id_kind_position_segment_id_pk" PRIMARY KEY("job_id","kind","position","segment_id")
);
--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "transcript_sealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "transcript_line_count" integer;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "line_number" integer;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "clock_uncertainty_ms" bigint;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "media_start_ms" bigint;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "media_end_ms" bigint;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "quality_flags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "duplicate_of_line" integer;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "published_epoch" bigint;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "source_segment_id" uuid;--> statement-breakpoint
-- Hand-written backfill (the generated part cannot express it). Lines written
-- before this migration are numbered per job in timeline order and take the
-- clock uncertainty of their frozen session. They keep no fencing token or
-- source timing, so they can never be sealed and never become readable.
UPDATE "transcript_segments" AS s SET "line_number" = n."line_number"
  FROM (SELECT "id", row_number() OVER (PARTITION BY "job_id" ORDER BY "start_ms", "id")::integer AS "line_number"
        FROM "transcript_segments") AS n
  WHERE n."id" = s."id";--> statement-breakpoint
UPDATE "transcript_segments" AS s SET "clock_uncertainty_ms" = j."clock_uncertainty_ms"
  FROM "job_input_sessions" AS j
  WHERE j."job_id" = s."job_id" AND j."session_id" = s."session_id";--> statement-breakpoint
ALTER TABLE "transcript_segments" ALTER COLUMN "line_number" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "transcript_segments" ALTER COLUMN "clock_uncertainty_ms" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_job_id_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_source_job_id_processing_jobs_id_fk" FOREIGN KEY ("source_job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summary_entries" ADD CONSTRAINT "summary_entries_job_id_meeting_summaries_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."meeting_summaries"("job_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summary_evidence" ADD CONSTRAINT "summary_evidence_entry_fk" FOREIGN KEY ("job_id","kind","position") REFERENCES "public"."summary_entries"("job_id","kind","position") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summary_evidence" ADD CONSTRAINT "summary_evidence_job_segment_fk" FOREIGN KEY ("job_id","segment_id") REFERENCES "public"."transcript_segments"("job_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "summary_evidence_segment_idx" ON "summary_evidence" USING btree ("job_id","segment_id");--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_source_segment_id_transcript_segments_id_fk" FOREIGN KEY ("source_segment_id") REFERENCES "public"."transcript_segments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transcript_segments_source_idx" ON "transcript_segments" USING btree ("source_segment_id");--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_job_line_key" UNIQUE("job_id","line_number");--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_transcript_seal_valid" CHECK (("processing_jobs"."transcript_sealed_at" IS NULL) = ("processing_jobs"."transcript_line_count" IS NULL)
        AND ("processing_jobs"."transcript_line_count" IS NULL OR "processing_jobs"."transcript_line_count" >= 0));--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_line_valid" CHECK ("transcript_segments"."line_number" >= 1);--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_uncertainty_valid" CHECK ("transcript_segments"."clock_uncertainty_ms" BETWEEN 0 AND 9007199254740991);--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_media_valid" CHECK (("transcript_segments"."media_start_ms" IS NULL) = ("transcript_segments"."media_end_ms" IS NULL)
        AND ("transcript_segments"."media_start_ms" IS NULL OR ("transcript_segments"."media_start_ms" >= 0
          AND "transcript_segments"."media_end_ms" > "transcript_segments"."media_start_ms" AND "transcript_segments"."media_end_ms" <= 9007199254740991)));--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_flags_valid" CHECK ("transcript_segments"."quality_flags" <@ ARRAY['echo', 'possible_echo', 'repeat', 'implausible_rate', 'overlap']::text[]);--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_duplicate_valid" CHECK ("transcript_segments"."duplicate_of_line" IS NULL OR ("transcript_segments"."duplicate_of_line" >= 1
        AND "transcript_segments"."duplicate_of_line" <> "transcript_segments"."line_number"
        AND "transcript_segments"."quality_flags" && ARRAY['echo', 'repeat']::text[]));--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_provenance_valid" CHECK (("transcript_segments"."published_epoch" IS NULL OR "transcript_segments"."source_segment_id" IS NULL)
        AND ("transcript_segments"."published_epoch" IS NULL OR ("transcript_segments"."published_epoch" >= 1 AND "transcript_segments"."media_start_ms" IS NOT NULL)));--> statement-breakpoint
-- Hand-written guards (the generated part above cannot express triggers).
-- Results ADR 033. Every refusal is 23000, like the other guards.
--
-- A transcript line keeps its job, source, timing, speaker and original text.
-- Only "text" and "revision" change, for corrections. A line can be added or
-- removed only while the job's transcript is unsealed, and a line written by a
-- worker must carry the job's current fencing token. A rerun copy must repeat
-- a sealed line of the job it replaced. The job row is read FOR SHARE, so a
-- seal waits for a writer in flight, and a writer that comes after it sees it.
CREATE FUNCTION "transcript_segment_guard"() RETURNS trigger AS $$
DECLARE
  job record;
  source record;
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
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "transcript_segments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "transcript_segments"
FOR EACH ROW EXECUTE FUNCTION "transcript_segment_guard"();--> statement-breakpoint
-- The seal is set once and never changes. At the seal the stored lines must
-- match the count, come from the current claim or a rerun copy, keep timeline
-- order (start never decreases with the line number) and point every
-- suppressed line at a stored line.
CREATE FUNCTION "processing_job_transcript_seal"() RETURNS trigger AS $$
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
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "processing_jobs_transcript_seal" BEFORE UPDATE ON "processing_jobs"
FOR EACH ROW EXECUTE FUNCTION "processing_job_transcript_seal"();--> statement-breakpoint
-- A summary is written over a sealed transcript, by the current claim or as a
-- copy of the replaced job's sealed summary. It is staging until sealed_at and
-- fixed after. At the seal every entry cites at least one line.
CREATE FUNCTION "meeting_summary_guard"() RETURNS trigger AS $$
DECLARE
  job record;
  source record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.sealed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A sealed summary is fixed' USING ERRCODE = '23000';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.sealed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A sealed summary is fixed' USING ERRCODE = '23000';
    END IF;
    IF NEW.job_id <> OLD.job_id OR NEW.published_epoch IS DISTINCT FROM OLD.published_epoch
      OR NEW.source_job_id IS DISTINCT FROM OLD.source_job_id OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'A summary keeps its job and source' USING ERRCODE = '23000';
    END IF;
    IF NEW.sealed_at IS NOT NULL AND EXISTS (SELECT 1 FROM "summary_entries" e WHERE e.job_id = NEW.job_id
        AND NOT EXISTS (SELECT 1 FROM "summary_evidence" v
          WHERE v.job_id = e.job_id AND v.kind = e.kind AND v.position = e.position)) THEN
      RAISE EXCEPTION 'Every summary entry cites at least one transcript line' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.sealed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A summary is sealed after its entries are written' USING ERRCODE = '23000';
  END IF;
  SELECT lease_epoch, previous_job_id, transcript_sealed_at INTO job
    FROM "processing_jobs" WHERE id = NEW.job_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW; -- the foreign key refuses the summary
  END IF;
  IF job.transcript_sealed_at IS NULL THEN
    RAISE EXCEPTION 'A summary needs a sealed transcript' USING ERRCODE = '23000';
  END IF;
  IF NEW.published_epoch IS NOT NULL AND NEW.published_epoch <> job.lease_epoch THEN
    RAISE EXCEPTION 'A summary needs the current fencing token' USING ERRCODE = '23000';
  END IF;
  IF NEW.source_job_id IS NOT NULL THEN
    SELECT overview, language_tag, sealed_at INTO source FROM "meeting_summaries" WHERE job_id = NEW.source_job_id;
    IF NOT FOUND OR NEW.source_job_id IS DISTINCT FROM job.previous_job_id OR source.sealed_at IS NULL
      OR source.overview <> NEW.overview OR source.language_tag <> NEW.language_tag THEN
      RAISE EXCEPTION 'A rerun copies the sealed summary of the job it replaced unchanged' USING ERRCODE = '23000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "meeting_summaries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "meeting_summaries"
FOR EACH ROW EXECUTE FUNCTION "meeting_summary_guard"();--> statement-breakpoint
-- Entries and evidence change only while their summary is unsealed, keep
-- their keys, and evidence never cites a suppressed duplicate line. The
-- summary row is read FOR SHARE, so a seal waits for a writer in flight.
CREATE FUNCTION "summary_part_guard"() RETURNS trigger AS $$
DECLARE
  summary_job uuid;
  sealed timestamptz;
  duplicate integer;
BEGIN
  summary_job := CASE WHEN TG_OP = 'DELETE' THEN OLD.job_id ELSE NEW.job_id END;
  SELECT sealed_at INTO sealed FROM "meeting_summaries" WHERE job_id = summary_job FOR SHARE;
  IF sealed IS NOT NULL THEN
    RAISE EXCEPTION 'A sealed summary is fixed' USING ERRCODE = '23000';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.job_id <> OLD.job_id OR NEW.kind <> OLD.kind OR NEW.position <> OLD.position
      OR (TG_TABLE_NAME = 'summary_evidence' AND NEW <> OLD)) THEN
    RAISE EXCEPTION 'A summary entry keeps its place and evidence keeps its line' USING ERRCODE = '23000';
  END IF;
  IF TG_TABLE_NAME = 'summary_evidence' THEN
    SELECT duplicate_of_line INTO duplicate FROM "transcript_segments"
      WHERE job_id = NEW.job_id AND id = NEW.segment_id;
    IF duplicate IS NOT NULL THEN
      RAISE EXCEPTION 'Evidence cannot cite a suppressed duplicate line' USING ERRCODE = '23000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "summary_entries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "summary_entries"
FOR EACH ROW EXECUTE FUNCTION "summary_part_guard"();--> statement-breakpoint
CREATE TRIGGER "summary_evidence_guard" BEFORE INSERT OR UPDATE OR DELETE ON "summary_evidence"
FOR EACH ROW EXECUTE FUNCTION "summary_part_guard"();
