# ADR 044 · English words in English letters

**Status** Decided on 2026-12-27 by a member of the AI team after a real meeting, and implemented. Tested with scripted model replies only. Not yet run with a real model, so how many words it corrects is not measured. [FR-013](../requirements/SRS.md#fr-013), [FR-018](../requirements/SRS.md#fr-018) and [FR-027](../requirements/SRS.md#fr-027) apply.

## Context

In a real planning meeting, English words inside Arabic speech came out in Arabic letters: `المينيو سكرين` for "menu screen", `اليوزر جايد` for "user guide". The [Task 2.17 benchmark](032-cohere-speech-engine.md#task-217-benchmark) had already found this in Cohere, the first engine. Cohere [takes no prompt and no word list](https://docs.cohere.com/docs/transcribe), so neither the style prompt nor the project's vocabulary can prevent it.

## Decision

1. The speech worker corrects the lines after the timeline and its guards and before publishing. Items and summaries are therefore written from the corrected text. Times, order, flags and duplicates cannot change.
2. The correction is `tm-extract respell`, which uses the extraction worker's model chain. The speech worker runs it as it runs `stage` and `summarize`, and passes the text through stdin and stdout only.
3. The model names words and never returns a line. Its reply lists the line, the words as written and the English spelling.
4. The code makes each change, and refuses it unless the words stand in that line, the reply is plain English text and the two sound alike. Sound is the share of consonants in common, in order, and at least 0.6 is needed. `مشكلة` to "problem" is refused. Month names, and words with letters for sounds that English does not have, are refused too.
5. An attached article or preposition stays in Arabic: `بالكارد` becomes `بالـ card`. Since 2026-12-27 a word that the model names with another article (`الكارد`) also matches, and a "the" before the English word is dropped. Before, such a word was refused and stayed in Arabic letters.
6. A transcript is never held back for its spelling. Without a model, or after ten minutes, the lines are published as the engine wrote them, with a warning.

## Alternatives

- **Whisper first, with its prompt.** Its error rate was 32.5% against Cohere's 9.2% in the benchmark.
- **A fixed word list.** It misses every word nobody listed, and cannot tell `الأب` (the father) from "the app".
- **Let the model rewrite the lines.** It could change what a person said, and nothing could check it.

## Consequences

- The transcript no longer holds the engine's own spelling of a corrected word. It is not kept elsewhere.
- Transcript text goes to the same providers that already receive it for extraction ([provider consent](030-processing-jobs.md#provider-consent-d7)).
- One more model call for about every 4,000 characters of transcript, from the same free quota as extraction and the summary.
- The sound check cannot tell a loanword that is everyday Arabic (`كاش`) from an English word. The model is asked to leave those out.
- Meetings that were already processed keep their text until they are processed again.
- It does not correct a line that the engine translated or misheard.
