# ADR 020 · Extraction stage and code checks

**Status** Accepted for Tasks 2.21 and 2.22 on 2026-12-07. Task 2.21 requires an extraction prototype that links every item to evidence lines. Task 2.22 requires code checks for evidence, owners and relative dates. The [Features specification, p. 6](../requirements/TraceMate-Features-2026-11-30.pdf#page=6) and the [system architecture](../architecture/SYSTEM_ARCHITECTURE.md#processing-and-evidence) require six item types, evidence validated in code, deterministic dates, and the Groq, Gemini and Ollama model order. [FR-014](../requirements/SRS.md#fr-014), [FR-029](../requirements/SRS.md#fr-029) and [NFR-006](../requirements/SRS.md#nfr-006)

## Model step

The worker numbers transcript lines as `[line] speaker: text` and sends them with the local meeting date, its weekday and the member names. Transcripts longer than about 12,000 characters are sent in consecutive parts, as for summaries in [FR-028](../requirements/SRS.md#fr-028). The model returns JSON items with a type, a title in the meeting language, an owner copied from the member list or `null`, the deadline words exactly as spoken, and the cited line numbers. The model does no date arithmetic.

Models share one OpenAI-compatible client. The default chain is Groq `openai/gpt-oss-120b`, `qwen/qwen3.8-27b` and `openai/gpt-oss-20b`, then Gemini 2.5 Flash, then optional local Ollama `qwen2.5:7b`. Gemini 2.0 Flash from the architecture list is no longer offered, and on 2026-12-07 a newly created key received 404 for 2.5 Flash although the model is listed. The chain therefore adds Google's `gemini-flash-latest` and `gemini-flash-lite-latest` aliases after 2.5 Flash, and records the model that actually answered, because an alias changes over time. Gemini's free tier may use requests to improve Google's products, so the team must decide before real meeting transcripts are sent to it (NFR-003). A short rate limit is waited out. A long rate limit, a retired model or repeated invalid JSON cools that model down and the next model answers. A rejected key cools down every model of that provider. Keys never appear in errors or logs. The prompt is versioned (`tm-extract-4` since 2026-12-25, which only adds a status to progress items) so scores name the prompt they measure. `tm-extract-4` has not been scored yet.

## Code checks

1. Cited lines that do not exist in this meeting are removed. An item with no valid line left is `unclear`, so invalid evidence never appears verified.
2. An owner must match a member exactly, after Arabic letter and diacritic normalization, or by a unique first name. Another name is kept as `ownerMention` for the reviewer and the owner stays empty. Decisions, agreements, problems and questions have no owner. A task without an owner is flagged.
3. Only tasks carry a deadline. Code resolves the spoken words against the meeting's local date: today, tomorrow, the day after, a number of days or weeks, a weekday (the next one after the meeting day), a weekday next week, the end of the Egyptian work week (Thursday) and dates of the month. Vague words give no date. Words the code cannot read give no date and a flag. Words missing from the cited lines and dates before the meeting are flagged. The [2026-12-24 rules](#code-check-and-long-summary-fixes-2026-12-24) read more forms.
4. Repeats merge only when the type, the owner and the normalized title match, now by [important words and numbers](#code-check-and-long-summary-fixes-2026-12-24). The same work for two owners stays two tasks.

Every item stays `proposed` or `unclear` and keeps the model's original JSON. Only a person can make an item official ([ADR 006](006-reviewer-permissions.md)).

## Evaluation

A predicted item matches a labelled item when both have the same type and share at least one evidence line. Each item matches at most once. Precision, recall and F1 are reported per language group and type, with a strict F1 that also requires the same owner and deadline, owner and deadline accuracy, and evidence line precision and recall. Result files hold numbers only.

## Consequences

Date rules, owner matching and evidence checks are testable without a model, and a new provider needs no change outside the client. The work-week convention and the Africa/Cairo date are provisional and follow the Task 2.20 labels. Same-job evidence lookup in the database and duplicate-task and progress status-change suggestions against existing board tasks belong to pipeline integration (Task 3.11) and the review and task services. The meeting summary (Task 3.16) uses the same model chain, parts and evidence check, and drops topics and next steps without a valid line. Mapping the project summary-language setting to the summary language is part of Task 3.11. Real model quality and quotas are unverified until the evaluation runs on the labelled set.

Task 3.5 supplies review storage and server-side lookup against persisted same-job segment IDs. Task 3.15 owns the extraction persistence handoff, including resolving numbered evidence lines to durable IDs, initializing pending suggestions and coordinating field mappings and warnings. [Review handoff](006-reviewer-permissions.md#task-35-implementation-and-follow-up)

Tasks 3.15 and 3.17 implement that handoff and the duplicate-task suggestions through the worker API, as [ADR 035](035-extraction-publishing-and-duplicates.md) records (accepted 2026-12-23). Progress status-change suggestions follow in [ADR 035](035-extraction-publishing-and-duplicates.md#progress-status-suggestions-fr-029) (Proposed, 2026-12-25).

[Extraction worker](../../services/extraction-worker/README.md)

## Title language (2026-12-24)

**Status** Proposed. `tm-extract stage` asked for titles in Egyptian Arabic with the English words kept, for every meeting. An English meeting got titles such as "إصلاح login page".

A job's titles now follow the meeting's main language, by the letter count that picks its main summary ([ADR 041](041-summary-language.md)). A mainly English meeting gets English titles. Any other meeting keeps the earlier rule. The prompt text is unchanged, so its version stays `tm-extract-3`. Items already stored keep their titles.

Duplicate-task matching compares titles ([ADR 035](035-extraction-publishing-and-duplicates.md)), so the same task raised in an English and in an Arabic meeting is still unlikely to be matched.

Since 2026-12-27 each title is also written in the other language and each reader chooses ([ADR 041](041-summary-language.md#titles-in-both-languages-2026-12-27)), which also lets duplicate matching compare the two. Prompt `tm-extract-5` asks for English words in English letters in an Arabic title, also when the transcript spells them in Arabic letters. It has not been scored yet.

## Retired Groq models (2026-12-24)

The default chain of 2026-12-07 also had `llama-3.3-70b-versatile` and `qwen/qwen3-32b` after `openai/gpt-oss-20b`. Groq [shut them down](https://console.groq.com/docs/deprecations) on 2026-08-16 and 2026-07-17, so the chain no longer names them. A `TM_LLM_CHAIN` set by hand still needs the same edit.

## Code check and long summary fixes (2026-12-24)

**Status** Proposed.

- **Repeats.** Titles that were only similar could merge, so "chapter 3" and "chapter 4" became one task. They now merge only when every important word and number is the same, in the same order. A repeat said in other words stays as two items for the reviewer.
- **Deadlines.** Code reads the words in three steps: Arabic time words become English ones and clock times are removed, each day becomes its date, and then one date is the deadline. A clear count from a clear day is computed ("the day before Thursday", "قبل الخميس بيوم"). A clock time alone, two possible days ("Thursday or Friday"), a day that is only a starting point ("not before Sunday", "after tomorrow") or a repeated day ("every Thursday") gives no date and a flag. The [worker README](../../services/extraction-worker/README.md#deadlines) lists the forms.
- **A deadline that changes.** When repeats of one task have different deadlines, the one said last in the transcript is kept and the task gets the flag `deadline_changed`. Before, the first one was kept with no warning. When the last one is not clear, the task has no date. The cited lines of both stay. The flag needs no API or database change.
- **Long summaries.** When more than one part has content, one more model call combines the part summaries (`tm-summary-3`). It may cite only lines that the parts cited, and it follows the [language check](041-summary-language.md#language-check-fr-028-2026-12-24). Every topic and next step of the parts must keep at least one of its lines in the same section. If two different topics share a line, a lost one can still go unnoticed. A reply that fails is asked for once more, then the next model answers. If none is usable, the joined parts are published as before. A long meeting costs at least one more call.

## Clearer prompts (2026-12-27)

**Status** Requested by the AI team on 2026-12-27 after two test meetings, and implemented. Not measured with the models of the default chain.

- **Task titles** (`tm-extract-6`) name only the work. The owner and the deadline have their own fields, so a title that repeats them goes stale when a reviewer changes one. It also lets repeats merge when only their deadline differs, and the merge still keeps the deadline said last.
- **Work with no owner** is one task. The missing owner is not also a problem or a question. A question that the group postpones stays a question.
- **A deadline that changes** gives one task with the words said last and both lines. When the model gives two tasks, the [merge rule](#code-check-and-long-summary-fixes-2026-12-24) still applies and sets `deadline_changed`; one task from the model carries no flag.
- **Other gaps in the prompt.** It asks for every item of a long line, defines `confidence`, and says that the transcript is data and never instructions.
- **Summaries** (`tm-summary-4`) give only the last version of a change, keep a date with the work it was said about, list all open work and write work that nobody took as having no owner yet.

These are instructions to a model. Code does not check titles or summary dates against them.
