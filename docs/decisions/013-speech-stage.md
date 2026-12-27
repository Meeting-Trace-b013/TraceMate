# ADR 013 · Speech stage and swappable engine interface

**Status** Accepted for Task 2.19 on 2026-12-06. Task 2.19 requires silence removal and transcription behind a swappable interface. The [Features specification, pp. 5 and 10](../requirements/TraceMate-Features-2026-11-30.pdf#page=5) and the [system architecture](../architecture/SYSTEM_ARCHITECTURE.md#capture-and-audio-formats) require Silero VAD, a Groq Whisper and Faster-Whisper fallback chain, FLAC requests of at most five minutes of speech, and guards for prompt leakage, hallucination and repetition. [FR-027](../requirements/SRS.md#fr-027) and [FR-018](../requirements/SRS.md#fr-018)

## Engine interface

An engine receives one window of 16 kHz mono samples, an optional language and prompt, and a temperature. It returns segments with times relative to that window, the language it used or detected, and the exact model name. An engine that cannot serve a request raises `EngineUnavailable` with a retry delay. A failure that applies to the whole provider, such as a rejected key, is marked provider-wide. Engines contain no windowing, fallback or guard logic, so a new provider needs only this small adapter. The adapters are Groq Whisper, local Faster-Whisper, a placeholder that marks speech, and a scripted engine for deterministic tests.

## Stage

The stage owns the shared behavior:

1. Silero VAD finds speech regions of at most 25 seconds with 600 ms minimum silence and 250 ms padding. An energy detector can be chosen instead, and never replaces Silero by itself ([below](#speech-detector-vad-01-and-vad-03-2026-12-27)).
2. Each region gets a language from the project mode. Arabic and English modes are fixed. Mixed and auto modes use a local language detector. If the detector is unavailable, the engine detects, and a language outside Arabic and English is forced to Arabic.
3. Consecutive regions with one language are joined, separated by 0.6 s of silence, into windows of at most 300 seconds. Each window keeps a map from its own time back to the unaltered track timeline, including word times.
4. The first engine not cooling down transcribes the window. On `EngineUnavailable`, that engine, or every engine of the provider, cools down for the given delay and the next engine is tried. The default order is Cohere `cohere-transcribe-2.0` ([ADR 032](032-cohere-speech-engine.md), since Task 2.17), Groq `whisper-large-v3-turbo`, Groq `whisper-large-v3`, then the best already-downloaded local model among `large-v3-turbo`, `large-v3`, `medium` and `small`. An engine whose key is not set is skipped. Only the last local candidate may be downloaded during a job.
5. Guards run on every engine result. Output that copies four or more consecutive prompt words is redone without the prompt. Output above Whisper's 2.4 compression ratio is retried at temperature 0.3 and the less repetitive result is kept. Known subtitle hallucinations and segments the engine marks as probable silence with low confidence are dropped. Remaining repeated phrases are collapsed.
6. Each finished window is reported at once. A resumed attempt passes the finished windows back and only the remaining windows are sent. When every engine is unavailable the stage stops with the shortest retry delay.

## Speech detector (VAD-01 and VAD-03, 2026-12-27)

**Problem.** The shared development worker ran the energy detector, and a missing Silero switched to it with only a warning. In a real meeting on 2026-12-27 a participant's two answers, about 20 s apart, became one line, before what two others had said in between. The energy detector gives this result on synthetic audio: it set one threshold for the whole track, which muted audio, little speech or quiet speech pulled down to the level of the background.

**Decision.**

- Silero is the default everywhere, also in the `deploy:quick` worker, which installs the `local` extra. Its model is part of the package. It loads at start, and without it the command stops with an error and claims no job.
- The energy detector runs only when chosen with `--vad energy` or `TM_VAD=energy`. Its threshold is 8 dB over the background of the 30 s around each moment, and muted audio is left out.
- The `deploy:quick` worker passes `--no-detector`, so the extra does not change how mixed speech is sent.

**Measurement.** Synthetic Arabic and English speech (eSpeak NG) in white, pink and changing noise. A silence counts as missed when it is longer than 2.5 s and no second of it was found. Real meeting speech is not measured, nor are typing and breathing.

| Detector, 108 recordings of 60 s | Sentences found | Long silences missed | Goodbyes 12 dB quieter found |
| -------------------------------- | --------------- | -------------------- | ---------------------------- |
| Silero 0.2                       | 100%            | 0.4%                 | 69%                          |
| Silero 0.35 (chosen)             | 100%            | 0.4%                 | 62%                          |
| Silero 0.5 (its default)         | 99.2%           | 0%                   | 56%                          |
| Silero 0.65                      | 98.4%           | 0%                   | 46%                          |

On 144 other recordings of 120 s the energy detector missed 71% of the long silences before this change and 5% after it. It found every sentence both times.

## Consequences

The prototype's measured approach carries over unchanged, and Tasks 2.17 and 2.18 can compare engines and language modes with the same stage. Duplicate pickup across laptops needs several tracks and is handled by the meeting timeline of Tasks 3.13 and 3.14 ([ADR 009](009-speaker-overlap.md#implementation-tasks-313-and-314)). Reading chunks from storage, the job claim (PostgreSQL through the worker API, [ADR 030](030-processing-jobs.md)), and persisting checkpoints belong to the processing coordinator (Task 3.2) and pipeline integration (Task 3.11, [ADR 036](036-worker-job-loop.md), which runs this stage per session with the default chain). Real model quality, Groq quotas and local model performance are unverified until the benchmark runs on consented recordings. Task 2.18 measured the language modes and vocabulary hints on one read recording and proposes auto with a vocabulary list for mixed meetings in [ADR 031](031-speech-language-approach.md). Task 3.1 adds an optional `timestamps = False` engine attribute, for which the stage sends chunks of neighbouring speech regions of at most 30 s, and proposes Cohere Transcribe first in [ADR 032](032-cohere-speech-engine.md).

[Speech worker](../../services/speech-worker/README.md)
