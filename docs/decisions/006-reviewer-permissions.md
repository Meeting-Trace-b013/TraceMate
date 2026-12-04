# ADR 006 · Reviewer permissions

**Status** Proposed

## Problem

A suggestion can create a team task. Project membership alone does not establish who may approve changes.

## Available options

Let every member review, assign a fixed leader role, or authorize explicit project-scoped review capabilities.

## Recommended solution

Check active membership, review capability, item scope and current revision on the server. Keep edits pending. On approval, write the reviewer action and any task from an approved task-producing type in one transaction. Rejections produce no task. Record actor, action, revision and time.

## Trade-offs

Explicit checks and history support accountability but need a maintained capability mapping and conflict handling.

## Risks

The four role names, grants, self-review rules and task-producing extraction types need team approval. A demo account acting as leader and reviewer requires both capabilities and approval of that combination. A meeting leadership label alone grants no review authority in the proposal.
