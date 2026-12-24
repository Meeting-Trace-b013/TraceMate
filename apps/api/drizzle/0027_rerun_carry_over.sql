ALTER TABLE "extracted_items" DROP CONSTRAINT "extracted_items_publication_valid";--> statement-breakpoint
ALTER TABLE "extracted_items" ADD COLUMN "source_item_id" uuid;--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_source_item_id_extracted_items_id_fk" FOREIGN KEY ("source_item_id") REFERENCES "public"."extracted_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_source_item_key" UNIQUE("source_item_id");--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_publication_valid" CHECK (("extracted_items"."published_epoch" IS NULL OR "extracted_items"."source_item_id" IS NULL)
        AND ("extracted_items"."published_epoch" IS NULL OR ("extracted_items"."position" IS NOT NULL AND "extracted_items"."published_epoch" >= 1))
        AND ("extracted_items"."position" IS NULL OR ("extracted_items"."position" >= 1
          AND ("extracted_items"."published_epoch" IS NOT NULL OR "extracted_items"."source_item_id" IS NOT NULL))));--> statement-breakpoint
-- The 0012 guard, plus rerun copies: a copy names a sealed, pending item of the
-- replaced job and repeats it. The copied item is then decided only in the
-- newer job, so one suggestion never publishes two tasks. The evidence IDs in
-- the original are the one difference, because a copy cites its own job's lines.
CREATE OR REPLACE FUNCTION "extracted_item_guard"() RETURNS trigger AS $$
DECLARE
  job record;
  source record;
  task_project uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.published_epoch IS NOT NULL OR OLD.source_item_id IS NOT NULL THEN
      SELECT items_sealed_at INTO job FROM "processing_jobs" WHERE id = OLD.job_id FOR SHARE;
      IF job.items_sealed_at IS NOT NULL THEN
        RAISE EXCEPTION 'Sealed items are fixed' USING ERRCODE = '23000';
      END IF;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.job_id <> OLD.job_id OR NEW.position IS DISTINCT FROM OLD.position
      OR NEW.published_epoch IS DISTINCT FROM OLD.published_epoch
      OR NEW.source_item_id IS DISTINCT FROM OLD.source_item_id
      OR NEW.duplicate_of_task_id IS DISTINCT FROM OLD.duplicate_of_task_id THEN
      RAISE EXCEPTION 'An item keeps its job, place, token and duplicate link' USING ERRCODE = '23000';
    END IF;
    IF EXISTS (SELECT 1 FROM "extracted_items" WHERE source_item_id = OLD.id) THEN
      RAISE EXCEPTION 'An item carried to a rerun is reviewed there' USING ERRCODE = '23000';
    END IF;
    IF OLD.published_epoch IS NOT NULL OR OLD.source_item_id IS NOT NULL THEN
      SELECT items_sealed_at INTO job FROM "processing_jobs" WHERE id = OLD.job_id;
      IF job.items_sealed_at IS NULL THEN
        RAISE EXCEPTION 'An item is reviewed only after its job''s items are sealed' USING ERRCODE = '23000';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT p.lease_epoch, p.previous_job_id, p.transcript_sealed_at, p.items_sealed_at, m.project_id INTO job
    FROM "processing_jobs" p JOIN "meetings" m ON m.id = p.meeting_id
    WHERE p.id = NEW.job_id FOR SHARE OF p;
  IF NOT FOUND THEN
    RETURN NEW; -- the foreign key refuses the item
  END IF;
  IF NEW.published_epoch IS NOT NULL OR NEW.source_item_id IS NOT NULL THEN
    IF job.transcript_sealed_at IS NULL THEN
      RAISE EXCEPTION 'Items need a sealed transcript' USING ERRCODE = '23000';
    END IF;
    IF job.items_sealed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Sealed items are fixed' USING ERRCODE = '23000';
    END IF;
    IF NEW.published_epoch IS NOT NULL AND NEW.published_epoch <> job.lease_epoch THEN
      RAISE EXCEPTION 'An item needs the current fencing token' USING ERRCODE = '23000';
    END IF;
    IF NEW.review_status <> 'pending' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'A published item starts pending at revision 1' USING ERRCODE = '23000';
    END IF;
  END IF;
  IF NEW.source_item_id IS NOT NULL THEN
    SELECT i.*, p.items_sealed_at INTO source
      FROM "extracted_items" i JOIN "processing_jobs" p ON p.id = i.job_id
      WHERE i.id = NEW.source_item_id;
    IF NOT FOUND OR source.job_id IS DISTINCT FROM job.previous_job_id
      OR source.items_sealed_at IS NULL OR source.review_status <> 'pending'
      OR source.type_key <> NEW.type_key OR source.title <> NEW.title
      OR source.details <> NEW.details OR source.position IS DISTINCT FROM NEW.position
      OR source.duplicate_of_task_id IS DISTINCT FROM NEW.duplicate_of_task_id
      OR source.original - 'evidenceSegmentIds' <> NEW.original - 'evidenceSegmentIds' THEN
      RAISE EXCEPTION 'A rerun copies a sealed pending item of the job it replaced unchanged' USING ERRCODE = '23000';
    END IF;
  END IF;
  IF NEW.duplicate_of_task_id IS NOT NULL THEN
    SELECT project_id INTO task_project FROM "tasks" WHERE id = NEW.duplicate_of_task_id;
    IF FOUND AND task_project <> job.project_id THEN
      RAISE EXCEPTION 'A duplicate link names a task of the same project' USING ERRCODE = '23000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
