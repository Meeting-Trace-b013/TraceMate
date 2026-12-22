-- ADR 041: each account may choose the language it reads summaries in.
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"summary_language" text NOT NULL,
	CONSTRAINT "user_preferences_summary_language_valid" CHECK ("user_preferences"."summary_language" IN ('ar', 'en'))
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- A job may have one summary per language, Arabic and English.
-- Every summary stored before this migration is its meeting's main one.
ALTER TABLE "meeting_summaries" ADD COLUMN "is_main" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "summary_entries" ADD COLUMN "language_tag" text;--> statement-breakpoint
ALTER TABLE "summary_evidence" ADD COLUMN "language_tag" text;--> statement-breakpoint
-- The guards refuse any change to a sealed summary, so they are off while the
-- new columns are filled.
ALTER TABLE "meeting_summaries" DISABLE TRIGGER "meeting_summaries_guard";--> statement-breakpoint
ALTER TABLE "summary_entries" DISABLE TRIGGER "summary_entries_guard";--> statement-breakpoint
ALTER TABLE "summary_evidence" DISABLE TRIGGER "summary_evidence_guard";--> statement-breakpoint
UPDATE "meeting_summaries" SET "is_main" = true;--> statement-breakpoint
UPDATE "summary_entries" e SET "language_tag" = s."language_tag" FROM "meeting_summaries" s WHERE s."job_id" = e."job_id";--> statement-breakpoint
UPDATE "summary_evidence" v SET "language_tag" = s."language_tag" FROM "meeting_summaries" s WHERE s."job_id" = v."job_id";--> statement-breakpoint
ALTER TABLE "meeting_summaries" ENABLE TRIGGER "meeting_summaries_guard";--> statement-breakpoint
ALTER TABLE "summary_entries" ENABLE TRIGGER "summary_entries_guard";--> statement-breakpoint
ALTER TABLE "summary_evidence" ENABLE TRIGGER "summary_evidence_guard";--> statement-breakpoint
ALTER TABLE "summary_entries" ALTER COLUMN "language_tag" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "summary_evidence" ALTER COLUMN "language_tag" SET NOT NULL;--> statement-breakpoint
-- The language joins every key.
ALTER TABLE "summary_evidence" DROP CONSTRAINT "summary_evidence_entry_fk";--> statement-breakpoint
ALTER TABLE "summary_entries" DROP CONSTRAINT "summary_entries_job_id_meeting_summaries_job_id_fk";--> statement-breakpoint
ALTER TABLE "summary_evidence" DROP CONSTRAINT "summary_evidence_job_id_kind_position_segment_id_pk";--> statement-breakpoint
ALTER TABLE "summary_entries" DROP CONSTRAINT "summary_entries_job_id_kind_position_pk";--> statement-breakpoint
ALTER TABLE "meeting_summaries" DROP CONSTRAINT "meeting_summaries_pkey";--> statement-breakpoint
ALTER TABLE "meeting_summaries" DROP CONSTRAINT "meeting_summaries_language_valid";--> statement-breakpoint
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_language_valid" CHECK ("meeting_summaries"."language_tag" IN ('ar', 'en'));--> statement-breakpoint
ALTER TABLE "meeting_summaries" ADD CONSTRAINT "meeting_summaries_job_id_language_tag_pk" PRIMARY KEY("job_id","language_tag");--> statement-breakpoint
ALTER TABLE "summary_entries" ADD CONSTRAINT "summary_entries_job_id_language_tag_kind_position_pk" PRIMARY KEY("job_id","language_tag","kind","position");--> statement-breakpoint
ALTER TABLE "summary_evidence" ADD CONSTRAINT "summary_evidence_pk" PRIMARY KEY("job_id","language_tag","kind","position","segment_id");--> statement-breakpoint
ALTER TABLE "summary_entries" ADD CONSTRAINT "summary_entries_summary_fk" FOREIGN KEY ("job_id","language_tag") REFERENCES "public"."meeting_summaries"("job_id","language_tag") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summary_evidence" ADD CONSTRAINT "summary_evidence_entry_fk" FOREIGN KEY ("job_id","language_tag","kind","position") REFERENCES "public"."summary_entries"("job_id","language_tag","kind","position") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_summaries_one_main_idx" ON "meeting_summaries" USING btree ("job_id") WHERE "meeting_summaries"."is_main";--> statement-breakpoint
-- The 0010 guard, now per language.
CREATE OR REPLACE FUNCTION "meeting_summary_guard"() RETURNS trigger AS $$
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
    IF NEW.job_id <> OLD.job_id OR NEW.language_tag <> OLD.language_tag OR NEW.is_main <> OLD.is_main
      OR NEW.published_epoch IS DISTINCT FROM OLD.published_epoch
      OR NEW.source_job_id IS DISTINCT FROM OLD.source_job_id OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'A summary keeps its job and source' USING ERRCODE = '23000';
    END IF;
    IF NEW.sealed_at IS NOT NULL AND EXISTS (SELECT 1 FROM "summary_entries" e
        WHERE e.job_id = NEW.job_id AND e.language_tag = NEW.language_tag
        AND NOT EXISTS (SELECT 1 FROM "summary_evidence" v
          WHERE v.job_id = e.job_id AND v.language_tag = e.language_tag
            AND v.kind = e.kind AND v.position = e.position)) THEN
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
    SELECT overview, is_main, sealed_at INTO source FROM "meeting_summaries"
      WHERE job_id = NEW.source_job_id AND language_tag = NEW.language_tag;
    IF NOT FOUND OR NEW.source_job_id IS DISTINCT FROM job.previous_job_id OR source.sealed_at IS NULL
      OR source.overview <> NEW.overview OR source.is_main <> NEW.is_main THEN
      RAISE EXCEPTION 'A rerun copies the sealed summary of the job it replaced unchanged' USING ERRCODE = '23000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "summary_part_guard"() RETURNS trigger AS $$
DECLARE
  part record;
  sealed timestamptz;
  duplicate integer;
BEGIN
  part := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT sealed_at INTO sealed FROM "meeting_summaries"
    WHERE job_id = part.job_id AND language_tag = part.language_tag FOR SHARE;
  IF sealed IS NOT NULL THEN
    RAISE EXCEPTION 'A sealed summary is fixed' USING ERRCODE = '23000';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.job_id <> OLD.job_id OR NEW.language_tag <> OLD.language_tag
      OR NEW.kind <> OLD.kind OR NEW.position <> OLD.position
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
$$ LANGUAGE plpgsql;
