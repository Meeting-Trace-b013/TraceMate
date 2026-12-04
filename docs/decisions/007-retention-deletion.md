# ADR 007 · Retention and deletion

**Status** Deferred

## Problem

Raw voice, text, review evidence, device buffers and backups may survive after capture or withdrawal. The team has not set a retention period or assigned deletion authority.

## Available options

Purge after processing, retain until a project owner deletes, or use separate expiry periods by data class.

## Recommended solution

Before collecting real meeting data, approve a policy for each data class and the notice describing it. For controlled tests use a consented script, restrict access and verify cleanup after the run. A withdrawal immediately stops capture and blocks affected inputs. Quarantine pending a decision about earlier data.

## Trade-offs

Earlier purge limits exposure and reduces opportunities for retranscription and dispute review. Retained evidence needs continued access controls.

## Risks

Decide who may delete what, approved-task and audit treatment, device cleanup, backup expiry and recovery. Make deletion retryable, revoke access immediately, and prevent in-flight jobs or restores from republishing withdrawn data.
