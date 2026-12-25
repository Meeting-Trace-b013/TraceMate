CREATE TABLE "deleted_project_members" (
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"deletion_id" uuid NOT NULL,
	CONSTRAINT "deleted_project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "archived_by" uuid;--> statement-breakpoint
ALTER TABLE "deleted_project_members" ADD CONSTRAINT "deleted_project_members_deletion_id_deletion_log_id_fk" FOREIGN KEY ("deletion_id") REFERENCES "public"."deletion_log"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deleted_project_members_user_idx" ON "deleted_project_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_archive_valid" CHECK (("projects"."archived_at" IS NULL) = ("projects"."archived_by" IS NULL));--> statement-breakpoint
-- Project archive and deletion (FEAT-11, ADR 043). Like the deletion log, the
-- record of a deleted project's members is never changed or removed.
CREATE TRIGGER "deleted_project_members_append_only" BEFORE UPDATE OR DELETE ON "deleted_project_members"
  FOR EACH ROW EXECUTE FUNCTION "reject_deletion_record_change"();
