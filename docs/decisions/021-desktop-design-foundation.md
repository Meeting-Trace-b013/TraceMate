# ADR 021 · Desktop design foundation

**Status:** Proposed for human review on the desktop design foundation PR, December 7, 2026.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Context

The current Electron renderer uses a single dark stylesheet and a narrow shell for account, project, meeting and consent UI. Its visual hierarchy obscures the next action in some window sizes. Future frontend work needs a shared design standard and evidence from the actual desktop application.

## Proposal

Keep the renderer in React and plain CSS. Adopt [semantic tokens and desktop component conventions](../design/DESIGN_SYSTEM.md) in scoped presentation changes. Keep one set of project skill instructions in Codex's repository path and provide Claude Code entry points that load the same files. Use version-pinned specialist reading material for critique and review. Make [Electron screenshots](../design/VISUAL_VERIFICATION.md) part of visual PR review.

Extending the current stylesheet without a design standard would leave token roles, interaction states and verification up to individual tasks. Adopting an external component system or a full agent plugin stack would add dependencies and workflow assumptions before the current redesign slices demonstrate a need for them.

The [audit](../design/AUDIT.md) records the existing renderer and orders the follow-up work. The foundation adds guidance and evidence. Approved product requirements, renderer architecture and acceptance status continue to be tracked in their existing documents.
