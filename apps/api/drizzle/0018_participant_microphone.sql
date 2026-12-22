ALTER TABLE "participants" ADD COLUMN "microphone_state" text;--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "microphone_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "participants" ADD CONSTRAINT "participants_microphone_valid" CHECK (
      ("participants"."microphone_state" IS NULL AND "participants"."microphone_reported_at" IS NULL)
      OR ("participants"."microphone_state" IN ('ready', 'no_permission', 'no_device') AND "participants"."microphone_reported_at" IS NOT NULL)
    );