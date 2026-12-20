LOCK TABLE "projects", "project_members" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
    inconsistent text;
BEGIN
    SELECT string_agg(format('%s (owners=%s, leaders=%s)', id, owners, leaders), ', ' ORDER BY id)
    INTO inconsistent
    FROM (
        SELECT p.id,
            count(*) FILTER (WHERE pm.role_key = 'owner') AS owners,
            count(*) FILTER (WHERE pm.role_key = 'leader') AS leaders
        FROM projects p
        LEFT JOIN project_members pm ON pm.project_id = p.id
        GROUP BY p.id
    ) AS counts
    WHERE owners <> 1 OR leaders > 1;
    IF inconsistent IS NOT NULL THEN
        RAISE EXCEPTION 'Ambiguous legacy project leadership: %', inconsistent USING ERRCODE = '23514';
    END IF;
END;
$$;
--> statement-breakpoint
DROP TRIGGER "project_members_owner_is_immutable" ON "project_members";
--> statement-breakpoint
DROP TRIGGER "projects_require_owner" ON "projects";
--> statement-breakpoint
DROP FUNCTION "project_owner_is_immutable"();
--> statement-breakpoint
DROP FUNCTION "project_requires_owner"();
--> statement-breakpoint
ALTER TABLE "project_members" DROP CONSTRAINT "project_members_role_valid";
--> statement-breakpoint
DROP INDEX "project_members_one_owner_idx";
--> statement-breakpoint
ALTER TABLE "project_members" ALTER COLUMN "role_key" SET DEFAULT 'member';
--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "can_review" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "legacy_owner_id" uuid;
--> statement-breakpoint
UPDATE "projects" p SET legacy_owner_id = pm.user_id
FROM project_members pm WHERE pm.project_id = p.id AND pm.role_key = 'owner';
--> statement-breakpoint
UPDATE "project_members" pm SET
    can_review = true,
    role_key = CASE
        WHEN pm.role_key = 'owner' AND NOT EXISTS (
            SELECT 1 FROM project_members other
            WHERE other.project_id = pm.project_id AND other.role_key = 'leader'
        ) THEN 'leader'
        ELSE 'member'
    END
WHERE pm.role_key IN ('owner', 'reviewer');
--> statement-breakpoint
CREATE UNIQUE INDEX "project_members_one_leader_idx" ON "project_members" ("project_id") WHERE role_key = 'leader';
--> statement-breakpoint
CREATE UNIQUE INDEX "project_members_one_co_leader_idx" ON "project_members" ("project_id") WHERE role_key = 'co_leader';
--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_role_valid" CHECK (role_key IN ('leader', 'co_leader', 'member'));
--> statement-breakpoint
CREATE FUNCTION "assert_project_leader"(target uuid) RETURNS void AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM projects WHERE id = target)
        AND NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = target AND role_key = 'leader') THEN
        RAISE EXCEPTION 'Project % requires a leader membership.', target USING ERRCODE = '23514';
    END IF;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION "check_project_leader"() RETURNS trigger AS $$
BEGIN
    IF TG_TABLE_NAME = 'projects' THEN
        PERFORM assert_project_leader(NEW.id);
    ELSE
        PERFORM assert_project_leader(OLD.project_id);
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "projects_require_leader"
AFTER INSERT ON "projects" DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "check_project_leader"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "project_members_keep_leader"
AFTER UPDATE OR DELETE ON "project_members" DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD.role_key = 'leader') EXECUTE FUNCTION "check_project_leader"();
