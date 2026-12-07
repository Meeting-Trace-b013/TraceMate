---
name: tracemate-design
description: Required workflow for TraceMate desktop UI planning, implementation and review. Use for renderer components, styles, layout, user-facing copy, accessibility, interactions and visual QA.
---

# TraceMate desktop design

Read the [desktop design system](../../../docs/design/DESIGN_SYSTEM.md) first. For a redesign, read the [baseline audit](../../../docs/design/AUDIT.md) and select an agreed slice. For changes visible in Electron, follow the [screenshot workflow](../../../docs/design/VISUAL_VERIFICATION.md).

1. Identify the user's task, applicable roles, existing renderer entry point, current states and any consent or recording guarantees. Use the approved product requirements and existing architecture to resolve behavior. Capture the affected baseline before editing.
2. Use the [skill routing table](../../../docs/design/SKILLS.md#when-to-use-each-skill) to choose the relevant specialist. TraceMate's design system governs defaults and appearance. Repository architecture and approved requirements govern behavior.
3. Define the hierarchy and states for the slice. Implement within React and plain CSS, keeping privileged operations behind the existing preload bridge. Reuse semantic tokens and components. If the baseline lacks them, introduce only what the slice needs and document changes to the system.
4. Exercise the normal entry point and inspect before/after screenshots from Electron. Check keyboard navigation, viewport constraints and the changed states. Report actual observations, exclusions and artifact links in the PR.
