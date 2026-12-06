CREATE TABLE "audio_chunks" (
	"session_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"start_offset_ms" bigint NOT NULL,
	"duration_ms" integer NOT NULL,
	"byte_length" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "audio_chunks_session_id_sequence_pk" PRIMARY KEY("session_id","sequence"),
	CONSTRAINT "audio_chunks_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "audio_chunks_sequence_range" CHECK ("audio_chunks"."sequence" BETWEEN 0 AND 9007199254740991),
	CONSTRAINT "audio_chunks_offset_range" CHECK ("audio_chunks"."start_offset_ms" BETWEEN 0 AND 9007199254740991 - "audio_chunks"."duration_ms"),
	CONSTRAINT "audio_chunks_duration_range" CHECK ("audio_chunks"."duration_ms" BETWEEN 1 AND 30000),
	CONSTRAINT "audio_chunks_byte_length_range" CHECK ("audio_chunks"."byte_length" BETWEEN 1 AND 2097152),
	CONSTRAINT "audio_chunks_sha256_valid" CHECK ("audio_chunks"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "audio_storage_identity" (
	"singleton" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"namespace" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "audio_storage_singleton" CHECK ("audio_storage_identity"."singleton" = 1)
);
--> statement-breakpoint
CREATE TABLE "recording_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"consent_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"clock_uncertainty_ms" bigint NOT NULL,
	"mute_mode" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	CONSTRAINT "recording_sessions_uncertainty_range" CHECK ("recording_sessions"."clock_uncertainty_ms" BETWEEN 0 AND 9007199254740991),
	CONSTRAINT "recording_sessions_status_valid" CHECK ("recording_sessions"."status" IN ('open', 'quarantined')),
	CONSTRAINT "recording_sessions_mute_mode_valid" CHECK ("recording_sessions"."mute_mode" IN ('default', 'strict'))
);
--> statement-breakpoint
ALTER TABLE "audio_chunks" ADD CONSTRAINT "audio_chunks_session_id_recording_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."recording_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_id_participant_unique" UNIQUE("id","participant_id");--> statement-breakpoint
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_consent_participant_fk" FOREIGN KEY ("consent_id","participant_id") REFERENCES "public"."consent_records"("id","participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recording_sessions_participant_idx" ON "recording_sessions" USING btree ("participant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recording_sessions_one_open" ON "recording_sessions" USING btree ("participant_id") WHERE "recording_sessions"."status" = 'open';
--> statement-breakpoint
INSERT INTO "audio_storage_identity" DEFAULT VALUES;
