# ADR 041 · Summary language per reader

**Status** Proposed on 2026-12-23. Team approval was not recorded until the maintainer accepted it on 2026-12-23 (below). L1 to L7 are implemented (migration 0022, task number unassigned) with automated checks on synthetic data ([evidence](../TEST_STRATEGY.md#summary-language-per-reader-unassigned-2026-12-23)). No real model or real meeting has run through it yet. It amends [ADR 033](033-results-persistence.md), which stored one summary per job.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Context

[FR-028](../requirements/SRS.md#fr-028) wrote each meeting's summary in one language: the main language of the meeting or the project's fixed one. A team with Arabic and English readers had to share it. The project's summary language setting ([FR-018](../requirements/SRS.md#fr-018)) was stored but nothing used it.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Every job has up to two summaries, Arabic (`ar`) and English (`en`). The language is part of the key of `meeting_summaries`, `summary_entries` and `summary_evidence`. `is_main` marks the one in the meeting's main language, and a job has at most one main summary.                |
| L2  | The worker writes each summary from the transcript, not one as a translation of the other, so every topic and next step in both cites its own transcript lines.                                                                                                                       |
| L3  | The worker publishes the main summary first. Publishing it removes everything an earlier attempt left. The other language then replaces only itself. Both are sealed together when the summarizing stage completes.                                                                   |
| L4  | If no model answers for the main summary, the job fails as before. If none answers for the other language, the job keeps the main summary alone and still succeeds.                                                                                                                   |
| L5  | A withdrawal that withholds a summary (ADR 033, R13) withholds both languages, also when it comes between the two uploads.                                                                                                                                                            |
| L6  | Each account saves the language it reads summaries in (`user_preferences`). It applies to all its meetings and devices and changes nothing for other members.                                                                                                                         |
| L7  | A read uses the first of these that applies: the language asked for, the reader's saved one, the project's setting, the meeting's main language. If the meeting has no summary in that language, the main one is returned. The answer names its language and the languages available. |

## Alternatives

- **Translate when a reader asks.** It saves work for meetings nobody switches, but the first reader waits for a model, the API would need model keys, and translated text has no evidence check of its own.
- **Write one summary in the project's language.** This was the earlier rule. It cannot serve two readers of one meeting.
- **Keep the choice on the desktop only.** It needs no table, but the choice would be lost on another laptop.

## Consequences

- The summarizing stage makes about twice as many model calls, which matters on the free tiers.
- The two summaries are written separately, so they can differ in wording and in which topics they list.
- Summaries stored before migration 0022 stay as they are, marked as the main one. Those meetings have one language and the desktop shows no switch for them. A rerun from the start writes both.
- The migration turns the summary guards off while it fills the new columns, then on again in the same transaction. It stops if a stored summary has a language other than `ar` or `en`.
