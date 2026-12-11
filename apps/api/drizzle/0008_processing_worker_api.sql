ALTER TABLE "processing_jobs" ADD COLUMN "lease_epoch" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "previous_job_id" uuid;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "rerun_mode" text;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_previous_job_id_processing_jobs_id_fk" FOREIGN KEY ("previous_job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "processing_jobs_one_rerun_per_job" ON "processing_jobs" USING btree ("previous_job_id") WHERE "processing_jobs"."previous_job_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_epoch_range" CHECK ("processing_jobs"."lease_epoch" >= 0);--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_rerun_valid" CHECK (("processing_jobs"."previous_job_id" IS NULL) = ("processing_jobs"."rerun_mode" IS NULL)
        AND ("processing_jobs"."rerun_mode" IS NULL OR "processing_jobs"."rerun_mode" IN ('resume_from_checkpoint', 'from_start', 'analysis_only')));--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_superseded_valid" CHECK ("processing_jobs"."superseded_at" IS NULL OR "processing_jobs"."status" IN ('succeeded', 'failed', 'cancelled'));--> statement-breakpoint
-- Hand-written guard (the generated part above cannot express it). A job also
-- keeps the link to the job it replaced. Only the replaced job's superseded_at
-- may change after creation.
CREATE OR REPLACE FUNCTION "processing_job_identity_is_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.meeting_id <> OLD.meeting_id OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at
    OR NEW.previous_job_id IS DISTINCT FROM OLD.previous_job_id OR NEW.rerun_mode IS DISTINCT FROM OLD.rerun_mode THEN
    RAISE EXCEPTION 'A processing job keeps its meeting, requester, creation time and rerun link' USING ERRCODE = '23000';
  END IF;
  IF NEW.lease_epoch < OLD.lease_epoch THEN
    RAISE EXCEPTION 'A fencing token never decreases' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
