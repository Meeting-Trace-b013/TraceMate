CREATE TABLE "task_source_items" (
	"task_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"linked_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "task_source_items_task_id_item_id_pk" PRIMARY KEY("task_id","item_id"),
	CONSTRAINT "task_source_items_item_id_unique" UNIQUE("item_id")
);
--> statement-breakpoint
ALTER TABLE "extracted_items" ADD COLUMN "position" integer;--> statement-breakpoint
ALTER TABLE "extracted_items" ADD COLUMN "published_epoch" bigint;--> statement-breakpoint
ALTER TABLE "extracted_items" ADD COLUMN "duplicate_of_task_id" uuid;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "items_sealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_source_items" ADD CONSTRAINT "task_source_items_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_source_items" ADD CONSTRAINT "task_source_items_item_id_extracted_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."extracted_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_duplicate_of_task_id_tasks_id_fk" FOREIGN KEY ("duplicate_of_task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extracted_items_duplicate_idx" ON "extracted_items" USING btree ("duplicate_of_task_id");--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_job_position_key" UNIQUE("job_id","position");--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_publication_valid" CHECK (("extracted_items"."position" IS NULL) = ("extracted_items"."published_epoch" IS NULL)
        AND ("extracted_items"."position" IS NULL OR ("extracted_items"."position" >= 1 AND "extracted_items"."published_epoch" >= 1)));--> statement-breakpoint
ALTER TABLE "extracted_items" ADD CONSTRAINT "extracted_items_duplicate_valid" CHECK ("extracted_items"."duplicate_of_task_id" IS NULL OR "extracted_items"."type_key" = 'task');--> statement-breakpoint
-- Hand-written part (ADR 035, Tasks 3.15 and 3.17). The generated part above
-- cannot express it. Every refusal is 23000, like the 0010 and 0011 guards.
--
-- Backfill: a task approved before this migration lists its one source item.
INSERT INTO "task_source_items" ("task_id", "item_id", "linked_at")
  SELECT "id", "source_item_id", clock_timestamp() FROM "tasks" WHERE "source_item_id" IS NOT NULL;--> statement-breakpoint
-- E2 and E3. An item published by a worker carries the job's current fencing
-- token and is written only over a sealed transcript and before the items
-- seal, as a fresh pending revision. Before the seal it can be removed (a
-- retry replaces the list whole) but not reviewed; after the seal it stays and
-- only review changes it. Its job, place, token and duplicate link never
-- change. A duplicate link names a task of the item's own project. Rows with
-- no token (fixtures and rows from before 0012) keep their earlier behavior.
CREATE FUNCTION "extracted_item_guard"() RETURNS trigger AS $$
DECLARE
  job record;
  task_project uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.published_epoch IS NOT NULL THEN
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
      OR NEW.duplicate_of_task_id IS DISTINCT FROM OLD.duplicate_of_task_id THEN
      RAISE EXCEPTION 'An item keeps its job, place, token and duplicate link' USING ERRCODE = '23000';
    END IF;
    IF OLD.published_epoch IS NOT NULL THEN
      SELECT items_sealed_at INTO job FROM "processing_jobs" WHERE id = OLD.job_id;
      IF job.items_sealed_at IS NULL THEN
        RAISE EXCEPTION 'An item is reviewed only after its job''s items are sealed' USING ERRCODE = '23000';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT p.lease_epoch, p.transcript_sealed_at, p.items_sealed_at, m.project_id INTO job
    FROM "processing_jobs" p JOIN "meetings" m ON m.id = p.meeting_id
    WHERE p.id = NEW.job_id FOR SHARE OF p;
  IF NOT FOUND THEN
    RETURN NEW; -- the foreign key refuses the item
  END IF;
  IF NEW.published_epoch IS NOT NULL THEN
    IF job.transcript_sealed_at IS NULL THEN
      RAISE EXCEPTION 'Items need a sealed transcript' USING ERRCODE = '23000';
    END IF;
    IF job.items_sealed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Sealed items are fixed' USING ERRCODE = '23000';
    END IF;
    IF NEW.published_epoch <> job.lease_epoch THEN
      RAISE EXCEPTION 'An item needs the current fencing token' USING ERRCODE = '23000';
    END IF;
    IF NEW.review_status <> 'pending' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'A published item starts pending at revision 1' USING ERRCODE = '23000';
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
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "extracted_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "extracted_items"
FOR EACH ROW EXECUTE FUNCTION "extracted_item_guard"();--> statement-breakpoint
-- E3. The items seal is set once, over a sealed transcript, and never changes.
-- At the seal every published item carries the current fencing token, so the
-- items of an earlier claim must be removed first.
CREATE FUNCTION "processing_job_items_seal"() RETURNS trigger AS $$
BEGIN
  IF OLD.items_sealed_at IS NOT NULL THEN
    IF NEW.items_sealed_at IS DISTINCT FROM OLD.items_sealed_at THEN
      RAISE EXCEPTION 'Sealed items stay sealed' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.items_sealed_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.transcript_sealed_at IS NULL THEN
    RAISE EXCEPTION 'Items are sealed after the transcript' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM "extracted_items" WHERE job_id = NEW.id
      AND published_epoch IS NOT NULL AND published_epoch <> NEW.lease_epoch) THEN
    RAISE EXCEPTION 'Only items of the current claim can be sealed' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "processing_jobs_items_seal" BEFORE UPDATE ON "processing_jobs"
FOR EACH ROW EXECUTE FUNCTION "processing_job_items_seal"();--> statement-breakpoint
-- E7. A task source is an approved task item of the task's own project. The
-- list only grows: a link is never moved or removed.
CREATE FUNCTION "task_source_item_guard"() RETURNS trigger AS $$
DECLARE
  item record;
  task_project uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A task source is never changed or removed' USING ERRCODE = '23000';
  END IF;
  SELECT i.type_key, i.review_status, m.project_id INTO item
    FROM "extracted_items" i
    JOIN "processing_jobs" p ON p.id = i.job_id
    JOIN "meetings" m ON m.id = p.meeting_id
    WHERE i.id = NEW.item_id;
  SELECT project_id INTO task_project FROM "tasks" WHERE id = NEW.task_id;
  IF item.type_key IS NULL OR task_project IS NULL THEN
    RETURN NEW; -- the foreign keys refuse the link
  END IF;
  IF item.type_key <> 'task' OR item.review_status <> 'approved' OR item.project_id <> task_project THEN
    RAISE EXCEPTION 'A task source is an approved task item of the same project' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "task_source_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "task_source_items"
FOR EACH ROW EXECUTE FUNCTION "task_source_item_guard"();
