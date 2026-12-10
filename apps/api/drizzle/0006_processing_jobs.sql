CREATE TABLE "job_inputs" (
	"job_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	CONSTRAINT "job_inputs_job_id_session_id_sequence_pk" PRIMARY KEY("job_id","session_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "processing_checkpoints" (
	"job_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"key" text NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "processing_checkpoints_job_id_stage_key_pk" PRIMARY KEY("job_id","stage","key")
);
--> statement-breakpoint
CREATE TABLE "processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"speech_settings" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"stage" text DEFAULT 'preparing' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"progress_percent" smallint DEFAULT 0 NOT NULL,
	"attempt" smallint DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"failure" jsonb,
	CONSTRAINT "processing_jobs_one_initial_job" UNIQUE("meeting_id"),
	CONSTRAINT "processing_jobs_stage_valid" CHECK ("processing_jobs"."stage" IN ('preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating')),
	CONSTRAINT "processing_jobs_state_valid" CHECK ("processing_jobs"."progress_percent" BETWEEN 0 AND 100 AND "processing_jobs"."attempt" >= 0
        AND ("processing_jobs"."status" IN ('queued', 'succeeded', 'failed', 'cancelled') OR "processing_jobs"."status" = "processing_jobs"."stage")
        AND (("processing_jobs"."status" = "processing_jobs"."stage") = ("processing_jobs"."lease_token" IS NOT NULL))
        AND (("processing_jobs"."lease_token" IS NULL) = ("processing_jobs"."lease_until" IS NULL))
        AND (("processing_jobs"."status" = 'succeeded') = ("processing_jobs"."progress_percent" = 100))
        AND (("processing_jobs"."status" = 'failed') = ("processing_jobs"."failure" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "recording_sessions" DROP CONSTRAINT "recording_sessions_status_valid";--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "expected_chunk_count" bigint;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "capture_gaps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD COLUMN "clock_samples" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_job_id_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_inputs" ADD CONSTRAINT "job_inputs_audio_chunk_fk" FOREIGN KEY ("session_id","sequence") REFERENCES "public"."audio_chunks"("session_id","sequence") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_checkpoints" ADD CONSTRAINT "processing_checkpoints_job_id_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."processing_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_inputs_session_idx" ON "job_inputs" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "processing_jobs_dispatch_idx" ON "processing_jobs" USING btree ("stage","available_at","id") WHERE "processing_jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "processing_jobs_expired_idx" ON "processing_jobs" USING btree ("stage","lease_until") WHERE "processing_jobs"."lease_until" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_manifest_valid" CHECK (("recording_sessions"."status" <> 'finalized' OR "recording_sessions"."expected_chunk_count" IS NOT NULL)
        AND ("recording_sessions"."status" <> 'open' OR "recording_sessions"."expected_chunk_count" IS NULL)
        AND ("recording_sessions"."expected_chunk_count" IS NULL OR "recording_sessions"."expected_chunk_count" BETWEEN 0 AND 9007199254740991));--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_status_valid" CHECK ("recording_sessions"."status" IN ('open', 'finalized', 'quarantined'));