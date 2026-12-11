CREATE TABLE "recorder_presence" (
	"participant_id" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"pause_reason" text,
	"mute_mode" text NOT NULL,
	"chunks_saved" bigint NOT NULL,
	"chunks_uploaded" bigint NOT NULL,
	"chunks_waiting" bigint NOT NULL,
	"last_heartbeat_at" timestamp with time zone NOT NULL,
	CONSTRAINT "recorder_presence_status_valid" CHECK ("recorder_presence"."status" IN ('idle', 'recording', 'paused')),
	CONSTRAINT "recorder_presence_pause_reason_valid" CHECK ("recorder_presence"."pause_reason" IS NULL OR "recorder_presence"."pause_reason" IN ('mute_detected', 'mute_unavailable', 'manual', 'device_interrupted', 'permission_lost')),
	CONSTRAINT "recorder_presence_paused_has_reason" CHECK (("recorder_presence"."status" = 'paused') = ("recorder_presence"."pause_reason" IS NOT NULL)),
	CONSTRAINT "recorder_presence_mute_mode_valid" CHECK ("recorder_presence"."mute_mode" IN ('default', 'strict')),
	CONSTRAINT "recorder_presence_counts_range" CHECK ("recorder_presence"."chunks_saved" BETWEEN 0 AND 9007199254740991
        AND "recorder_presence"."chunks_uploaded" BETWEEN 0 AND 9007199254740991
        AND "recorder_presence"."chunks_waiting" BETWEEN 0 AND 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "recorder_presence" ADD CONSTRAINT "recorder_presence_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;