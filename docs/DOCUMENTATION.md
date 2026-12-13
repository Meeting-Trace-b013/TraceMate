# Maintaining the TraceMate documentation

The [November 30 Features specification](requirements/TraceMate-Features-2026-11-30.pdf) defines approved product behavior. The [SRS](requirements/SRS.md) records that behavior as traceable requirements. The [architecture overview](architecture/overview.md) records the current stack decision. The [traceability matrix](requirements/TRACEABILITY.md) records where each requirement comes from, which task delivers it and how to check it. The [thesis manuscript](thesis/README.md) explains the problem, design, implementation and evaluation to an academic reader. The [changelog](DOCUMENTATION_CHANGELOG.md) records revisions to this collection.

## Maintaining affected documents

Follow the [execution modes](development/GIT_WORKFLOW.md#execution-modes) for when to identify documentation impact and when to make updates. Use changes and acceptance criteria to find relevant headings, requirement IDs and evidence. Open only those sections.

1. Identify affected requirement IDs, architecture sections, ADRs, interfaces and tests. Look up thesis chapters when the change affects the academic account of the problem, design, implementation or evaluation. If a requirement is missing, draft it from the agreed scope and identify its source. Keep a missing implementation visible as a delivery gap.
2. Put a new technical choice or change of direction in the [decision register](decisions/README.md). Preserve alternatives, rationale and status. Record who approved a change, when, and the issue, PR or meeting decision confirming it before labeling it accepted. Editing the thesis or merging an interface draft alone does not approve a policy.
3. Keep one normative SRS entry per requirement and one matrix row per ID. Allocate the next unused FR or NFR number. For a split or retirement, retain the old ID with a superseded marker and link its successors. The matrix can map many IDs to the same issue or test. Replace provisional task descriptions with real issue or PR links when available.
4. Update the matrix when delivery changes. Mark **Planned** while the behavior is absent and **Implemented** when inspectable code exists. Use **Verified** only for the exact acceptance scope supported by a passing test or documented run. Link the tested revision, test path, CI run or dated run sheet. Record failures, partial checks and uncovered platforms explicitly. Store sensitive evaluation materials outside Git.
5. Update only directly affected documents, diagrams and contracts in the same PR. Update thesis passages when academically relevant. Cite original research for external claims. For experimental claims, specify the sample, protocol, software revision and limitations. Leave unmeasured results open. If the task has no documentation impact, record the reason briefly in the PR.
6. Review changed Markdown, links and anchors. For requirement or traceability changes, check ID uniqueness and coverage in both directions. For ADR changes, confirm status against the register. Record the evidence and open decisions in the PR and follow the [Git workflow](development/GIT_WORKFLOW.md).

## Versions and history

Use one MAJOR.MINOR.PATCH version for the SRS, matrix and thesis collection. The current version is in the latest changelog entry and the three document entry points. A patch corrects wording, links or evidence without changing scope. A minor revision adds requirements, chapters or acceptance coverage. A major revision replaces an agreed baseline or makes acceptance criteria incompatible. During drafting, keep the major version at zero. A team-approved first baseline may become 1.0.0.

For a versioned change, update the three entry points and add a dated changelog entry with task or PR, affected IDs or chapters, substantive change, evidence and approval state. Keep changelog entries in reverse date order. Git tracks intermediate edits. Documentation versions are independent of application and API versions.
