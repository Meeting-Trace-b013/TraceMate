CREATE TABLE "idempotency_keys" (
	"actor_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"resource" text NOT NULL,
	"key" text NOT NULL,
	"request_digest" text NOT NULL,
	"response_status" smallint,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_actor_id_operation_resource_key_pk" PRIMARY KEY("actor_id","operation","resource","key")
);
--> statement-breakpoint
CREATE TABLE "project_members" (
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_key" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id"),
	CONSTRAINT "project_members_role_valid" CHECK ("project_members"."role_key" IN ('owner', 'leader', 'reviewer', 'member'))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"speech_language" text DEFAULT 'arabic' NOT NULL,
	"summary_language" text DEFAULT 'meeting_language' NOT NULL,
	"vocabulary" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "projects_name_valid" CHECK ("projects"."name" = btrim("projects"."name") AND char_length("projects"."name") BETWEEN 1 AND 100),
	CONSTRAINT "projects_speech_language_valid" CHECK ("projects"."speech_language" IN ('arabic', 'english', 'mixed', 'auto')),
	CONSTRAINT "projects_summary_language_valid" CHECK ("projects"."summary_language" IN ('meeting_language', 'arabic', 'english')),
	CONSTRAINT "projects_vocabulary_size" CHECK (cardinality("projects"."vocabulary") <= 200)
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_members_user_id_project_id_idx" ON "project_members" USING btree ("user_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_members_one_owner_idx" ON "project_members" USING btree ("project_id") WHERE "project_members"."role_key" = 'owner';--> statement-breakpoint
CREATE FUNCTION "project_owner_is_immutable"() RETURNS trigger AS $$
BEGIN
	IF OLD.role_key = 'owner'
		AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
		AND (TG_OP = 'DELETE' OR NEW.role_key IS DISTINCT FROM OLD.role_key OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.project_id IS DISTINCT FROM OLD.project_id) THEN
		RAISE EXCEPTION 'The project owner membership cannot be changed or removed.' USING ERRCODE = '23514';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "project_members_owner_is_immutable" BEFORE UPDATE OR DELETE ON "project_members" FOR EACH ROW EXECUTE FUNCTION "project_owner_is_immutable"();--> statement-breakpoint
CREATE FUNCTION "project_requires_owner"() RETURNS trigger AS $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = NEW.id AND role_key = 'owner') THEN
		RAISE EXCEPTION 'A project requires an owner membership.' USING ERRCODE = '23514';
	END IF;
	RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "projects_require_owner" AFTER INSERT ON "projects" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "project_requires_owner"();
