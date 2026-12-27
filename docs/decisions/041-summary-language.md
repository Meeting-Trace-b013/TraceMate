# ADR 041 · Summary language per reader

**Status** Proposed on 2026-12-23. Team approval was not recorded until the maintainer accepted it on 2026-12-23 (below). L1 to L7 are implemented (migration 0022, task number unassigned) with automated checks on synthetic data ([evidence](../TEST_STRATEGY.md#summary-language-per-reader-unassigned-2026-12-23)). No real model or real meeting has run through it yet. It amends [ADR 033](033-results-persistence.md), which stored one summary per job.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Context

[FR-028](../requirements/SRS.md#fr-028) wrote each meeting's summary in one language: the main language of the meeting or the project's fixed one. A team with Arabic and English readers had to share it. The project's summary language setting ([FR-018](../requirements/SRS.md#fr-018)) was stored but nothing used it.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Every job has up to two summaries, Arabic (`ar`) and English (`en`). The language is part of the key of `meeting_summaries`, `summary_entries` and `summary_evidence`. `is_main` marks the one in the meeting's main language, and a job has at most one main summary.                |
| L2  | The worker writes each summary from the transcript, not one as a translation of the other, so every topic and next step in both cites its own transcript lines. Replaced on 2026-12-25 by the [translation rule](#second-language-as-a-translation-2026-12-24).                       |
| L3  | The worker publishes the main summary first. Publishing it removes everything an earlier attempt left. The other language then replaces only itself. Both are sealed together when the summarizing stage completes.                                                                   |
| L4  | If no model answers for the main summary, the job fails as before. If none answers for the other language, the job keeps the main summary alone and still succeeds.                                                                                                                   |
| L5  | A withdrawal that withholds a summary (ADR 033, R13) withholds both languages, also when it comes between the two uploads.                                                                                                                                                            |
| L6  | Each account saves the language it reads summaries in (`user_preferences`). It applies to all its meetings and devices and changes nothing for other members.                                                                                                                         |
| L7  | A read uses the first of these that applies: the language asked for, the reader's saved one, the project's setting, the meeting's main language. If the meeting has no summary in that language, the main one is returned. The answer names its language and the languages available. |

## Language check (FR-028, 2026-12-24)

**Status** Proposed. It extends L4. In a trial with Groq and synthetic meetings, `gpt-oss-20b` answered in English when asked for Arabic, and the worker stored that text as the Arabic summary.

- The prompt (`tm-summary-2`) asks for the overview and every entry in the summary's language, even when the transcript is in another one.
- The worker checks each reply by counting words: at least half must be English for `en`, and at least a quarter Arabic for `ar`, because an Arabic summary keeps names and technical terms in English. The overview, the topics and the next steps are checked apart, and a topic summary or next step of four words or more needs at least one word in the language. An earlier version judged topics and next steps together, and a check in the app showed English next steps under Arabic topics.
- A reply that fails is asked for once more, naming the parts in the wrong language, then the next model answers. If no model writes in the language, L4 applies: the main summary fails the job, and the second one is left out.
- `tm-summary-3` adds a call that combines the parts of a long meeting ([ADR 020](020-extraction-stage.md#code-check-and-long-summary-fixes-2026-12-24)). The same language check applies to it. If no reply is usable, the checked part summaries are kept.
- Summaries already stored are not checked or changed. A rerun from the start writes them again.

## Second language as a translation (2026-12-24)

**Status** Accepted by the team on 2026-12-25. It replaces L2, which was accepted on 2026-12-23.

Under L2 the model read the transcript once per language and chose the topics and next steps each time. In an app test, the Arabic and English summaries of one meeting listed different next steps.

- The worker writes the main summary from the transcript and then translates the finished summary, after the parts of a long meeting are combined.
- The model translates text only. Code matches each entry by number and copies its evidence lines, so both languages have the same topics and next steps, in the same order, with the same evidence.
- A translation that adds, loses or empties an entry, or is in the wrong language, is asked for once more, then the next model answers. If none is usable, L4 keeps the main summary alone.
- What is empty in the main summary stays empty in the translation.
- A mistake in the main summary now appears in both languages. Code does not check that names, dates and numbers were translated correctly.

## Titles in both languages (2026-12-27)

**Status** Requested by the team on 2026-12-27 and implemented (migration 0033) with automated checks on synthetic data. The maintainer's approval is not recorded yet. No real model has run through it.

Each item had one title, in the language that the [title rule](020-extraction-stage.md#title-language-2026-12-24) gave the meeting. A team reading a mostly Arabic meeting saw every task in Arabic.

- **Both titles.** After the extraction, the worker asks a model for each title in the other language, at most 25 titles per call. The Arabic one keeps English words in English letters. The model sees and returns titles only, so it cannot change an owner, a deadline or evidence. A lost, repeated or empty title, or one in the wrong language, is asked for once more, then the next model answers. If none is usable, those items keep one title and the job goes on, as in L4.
- **One choice.** The language each account saves for summaries (L6) also picks its titles. The desktop shows the saved language, else the project's setting, else `title` itself. It changes nothing for other members.
- **`title` and `titles`.** `titles` holds `ar` and `en`, and `title` is always one of them. Items from before, manual tasks and failed translations have `titles` null. Approving an item copies both to its task, and a rerun carries both.
- **Edits.** Saving either title as it is changes nothing. New words replace both languages for everyone, because the API has no model to translate them.
- **Duplicates.** The matching of [ADR 035](035-extraction-publishing-and-duplicates.md) also compares the titles language by language, so the same task from an Arabic and an English meeting can be found.

**Separate choice for tasks.** It would let a person read summaries in one language and tasks in the other, at the cost of a second setting to explain. One choice was kept.

## Alternatives

- **Translate when a reader asks.** It saves work for meetings nobody switches, but the first reader waits for a model, the API would need model keys, and translated text has no evidence check of its own.
- **Write one summary in the project's language.** This was the earlier rule. It cannot serve two readers of one meeting.
- **Keep the choice on the desktop only.** It needs no table, but the choice would be lost on another laptop.

## Consequences

- Under L2 the summarizing stage made about twice as many model calls, which matters on the free tiers. The translation takes one call, also for a long meeting, unless a reply is asked for again.
- Under L2 the two summaries were written separately, so they could differ in wording and in which topics they list. The translation keeps the same entries.
- Summaries stored before migration 0022 stay as they are, marked as the main one. Those meetings have one language and the desktop shows no switch for them. A rerun from the start writes both.
- The migration turns the summary guards off while it fills the new columns, then on again in the same transaction. It stops if a stored summary has a language other than `ar` or `en`.
