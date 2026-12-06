CREATE TABLE "consent_notices" (
	"version" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"event_number" integer NOT NULL,
	"decision" text NOT NULL,
	"notice_version" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "consent_records_participant_event_unique" UNIQUE("participant_id","event_number"),
	CONSTRAINT "consent_records_event_positive" CHECK ("consent_records"."event_number" > 0),
	CONSTRAINT "consent_records_decision_valid" CHECK ("consent_records"."decision" IN ('granted', 'declined', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "meetings_id_project_unique" UNIQUE("id","project_id"),
	CONSTRAINT "meetings_title_nonempty" CHECK (char_length("meetings"."title") > 0),
	CONSTRAINT "meetings_lifecycle_valid" CHECK (
      ("meetings"."status" = 'scheduled' AND "meetings"."started_at" IS NULL AND "meetings"."ended_at" IS NULL)
      OR ("meetings"."status" = 'in_progress' AND "meetings"."started_at" IS NOT NULL AND "meetings"."ended_at" IS NULL)
      OR ("meetings"."status" = 'ended' AND "meetings"."started_at" IS NOT NULL AND "meetings"."ended_at" IS NOT NULL
        AND "meetings"."ended_at" >= "meetings"."started_at")
    )
);
--> statement-breakpoint
CREATE TABLE "participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"conference_app" text NOT NULL,
	"consent_state" text DEFAULT 'pending' NOT NULL,
	"consent_event_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "participants_meeting_user_unique" UNIQUE("meeting_id","user_id"),
	CONSTRAINT "participants_conference_app_valid" CHECK ("participants"."conference_app" IN ('teams', 'zoom', 'google_meet', 'discord', 'other')),
	CONSTRAINT "participants_consent_valid" CHECK (
      ("participants"."consent_state" = 'pending' AND "participants"."consent_event_number" = 0)
      OR ("participants"."consent_state" IN ('granted', 'declined', 'withdrawn') AND "participants"."consent_event_number" > 0)
    )
);
--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_notice_version_consent_notices_version_fk" FOREIGN KEY ("notice_version") REFERENCES "public"."consent_notices"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participants" ADD CONSTRAINT "participants_meeting_project_fk" FOREIGN KEY ("meeting_id","project_id") REFERENCES "public"."meetings"("id","project_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participants" ADD CONSTRAINT "participants_project_member_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."project_members"("project_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meetings_project_id_id_idx" ON "meetings" USING btree ("project_id","id");--> statement-breakpoint
CREATE INDEX "participants_meeting_id_id_idx" ON "participants" USING btree ("meeting_id","id");--> statement-breakpoint
CREATE INDEX "participants_project_user_idx" ON "participants" USING btree ("project_id","user_id");--> statement-breakpoint
INSERT INTO "consent_notices" ("version", "text") VALUES (
  'recording-v1',
  'Recording is optional. You can attend without granting recording consent. If you grant consent, TraceMate may capture only your device microphone and upload your track to the project server to produce a transcript and reviewable meeting information for authorized project users. You can withdraw consent.'
);
--> statement-breakpoint
CREATE FUNCTION "reject_consent_history_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Consent history is immutable.' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "consent_record_immutable" BEFORE UPDATE OR DELETE ON "consent_records"
FOR EACH ROW EXECUTE FUNCTION "reject_consent_history_change"();
--> statement-breakpoint
CREATE TRIGGER "consent_notice_immutable" BEFORE UPDATE OR DELETE ON "consent_notices"
FOR EACH ROW EXECUTE FUNCTION "reject_consent_history_change"();
