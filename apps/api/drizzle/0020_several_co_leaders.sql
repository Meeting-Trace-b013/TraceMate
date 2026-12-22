-- FR-043 (2026-12-22): a project may have any number of Co-Leaders. Exactly one
-- Leader stays enforced by project_members_one_leader_idx and the deferred
-- leader check. Drops only an index: no row changes.
DROP INDEX "project_members_one_co_leader_idx";
