# Labelling speech recordings

These rules produce the reference transcripts used to score speech models. Every labeller follows the same rules, so scores from different recordings and people can be compared. The scoring tool normalizes text with the rules in `tm-norm-1` (below). Spelling differences covered by those rules do not count as errors.

## Before labelling

- Use only recordings whose speakers consented to evaluation use. Write who consented and when in the manifest `consent` field.
- Keep audio and references outside the Git repository, for example in a private shared drive folder.
- Write the reference **by listening**, not by correcting a model transcript. Correcting the output of one model biases the reference towards that model. If time forces a draft, use a model that is not in the benchmark and say so in the manifest `notes`.
- A second bilingual team member checks each reference. Resolve disagreements by listening together. Record the checker in `notes`.

## What to write

1. **Write what was said, as it was said.** Keep Egyptian Arabic as spoken (`هنخلص`, `بكرة`, `عايزين`). Do not convert it to Modern Standard Arabic and do not fix grammar.
2. **Each word in its own script.** Arabic words in Arabic letters. English words in Latin letters (`meeting`, `deadline`, `backend`). Never write an English word in Arabic letters in the reference.
3. **Arabic article on English words.** Write it as `الـ meeting` or `ال meeting`. The scorer treats both the same.
4. **Names** as the person writes their own name. Technical terms as the project spells them (`TraceMate`, `GitHub`).
5. **Numbers** as digits when spoken as numbers (`3`, `15`, `2026`). Write times as spoken words when they are said as words (`الساعة تلاتة`). Use the same choice throughout one recording.
6. **Repetitions and false starts.** Write repeated words that were actually said (`أنا أنا هعمل`). Leave out a cut-off fragment of a word.
7. **Fillers.** Leave out `uh`, `um`, `ممم` and similar sounds. Keep words that carry meaning, such as `آه` and `أيوه` (yes) and `لأ` (no).
8. **Unclear speech.** Write `[inaudible]` where you cannot understand the words. Mark overlapping speech you cannot separate with `[overlap]`. Everything in square brackets is ignored by the scorer.
9. **Punctuation and diacritics** are optional and ignored by the scorer. Do not spend time on them.
10. One reference file per recording, UTF-8 text. Line breaks are allowed anywhere. If several people speak, write their words in the order they were spoken.

## Choosing the language label

| Label   | Use when                                                                      |
| ------- | ----------------------------------------------------------------------------- |
| `ar`    | Arabic speech, possibly with a few English names or product names             |
| `en`    | English speech                                                                |
| `mixed` | Arabic speech that regularly uses English words or sentences (code-switching) |

## Normalization rules (`tm-norm-1`)

Applied to both the reference and the model output before scoring:

1. Unicode NFKC, then lowercase.
2. Remove text in square brackets.
3. Remove Arabic diacritics and tatweel (`ـ`).
4. Unify letter variants: `أ إ آ ٱ` → `ا`, `ى` → `ي`, `ة` → `ه`, `ؤ` → `و`, `ئ` → `ي`.
5. Arabic-Indic digits (`٣`) → ASCII digits (`3`).
6. Punctuation and symbols → space.
7. Split a word where Arabic letters meet Latin letters (`الـmeeting` → `ال meeting`).
8. Remove the fillers `uh um umm hmm mm mmm er erm مم ممم امم اممم ااا`.
9. Collapse spaces.

A change to these rules needs a new version name, a note in this file and a rerun of every reported score. The scorer also reports an unnormalized WER so the effect of the rules stays visible.
