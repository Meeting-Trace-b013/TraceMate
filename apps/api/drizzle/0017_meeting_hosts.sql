CREATE TABLE "meeting_recording_windows" (
	"meeting_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"stopped_at" timestamp with time zone,
	CONSTRAINT "meeting_recording_windows_meeting_id_started_at_pk" PRIMARY KEY("meeting_id","started_at"),
	CONSTRAINT "meeting_recording_windows_order" CHECK ("meeting_recording_windows"."stopped_at" >= "meeting_recording_windows"."started_at")
);
--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN "host_user_id" uuid;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN "recording_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_recording_windows" ADD CONSTRAINT "meeting_recording_windows_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_recording_windows_one_open_idx" ON "meeting_recording_windows" USING btree ("meeting_id") WHERE "meeting_recording_windows"."stopped_at" IS NULL;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_host_project_member_fk" FOREIGN KEY ("project_id","host_user_id") REFERENCES "public"."project_members"("project_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meetings_project_host_idx" ON "meetings" USING btree ("project_id","host_user_id");--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_removed_role" CHECK ("project_members"."removed_at" IS NULL OR "project_members"."role_key" = 'member');
--> statement-breakpoint
-- Existing meetings have no reliable creator field. Assign an operational Host
-- as of this migration and leave all historical attribution intact.
UPDATE meetings m SET host_user_id = pm.user_id
FROM project_members pm WHERE pm.project_id = m.project_id AND pm.role_key = 'leader';
--> statement-breakpoint
ALTER TABLE meetings ALTER COLUMN host_user_id SET NOT NULL;
--> statement-breakpoint
-- Before group controls existed, the lifecycle and account consent bounded capture.
INSERT INTO meeting_recording_windows (meeting_id, started_at, stopped_at)
SELECT id, date_trunc('milliseconds', started_at), ended_at FROM meetings WHERE started_at IS NOT NULL;
--> statement-breakpoint
UPDATE meetings SET recording_started_at = started_at WHERE status = 'in_progress';
