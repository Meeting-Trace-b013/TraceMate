CREATE TABLE "attendance_intervals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	"leave_reason" text,
	CONSTRAINT "attendance_intervals_closed_valid" CHECK (("attendance_intervals"."left_at" IS NULL AND "attendance_intervals"."leave_reason" IS NULL)
        OR ("attendance_intervals"."left_at" >= "attendance_intervals"."joined_at"
          AND "attendance_intervals"."leave_reason" IN ('left', 'disconnected', 'meeting_ended')))
);
--> statement-breakpoint
ALTER TABLE "attendance_intervals" ADD CONSTRAINT "attendance_intervals_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_intervals_one_open_idx" ON "attendance_intervals" USING btree ("participant_id") WHERE "attendance_intervals"."left_at" IS NULL;--> statement-breakpoint
CREATE INDEX "attendance_intervals_participant_idx" ON "attendance_intervals" USING btree ("participant_id","joined_at");--> statement-breakpoint
-- Every attendance so far was one stay: from the join to the meeting end, or
-- still open in a live meeting (FEAT-09).
INSERT INTO "attendance_intervals" ("participant_id", "joined_at", "left_at", "leave_reason")
SELECT p."id", p."joined_at",
  CASE WHEN m."status" = 'ended' THEN greatest(m."ended_at", p."joined_at") END,
  CASE WHEN m."status" = 'ended' THEN 'meeting_ended' END
FROM "participants" p
JOIN "meetings" m ON m."id" = p."meeting_id";
