# 2. Literature review

### Recognizing mixed-language speech

Hamed, Vu and Abdennadher collected ArzEn from informal interviews with Egyptian bilingual speakers in a soundproof room. It provides an empirical example of spontaneous Egyptian Arabic–English switching relevant to the intended users. A laptop meeting introduces different acoustics, simultaneous speakers and operational interruptions. TraceMate therefore needs meeting-specific samples with marked switching points and reference transcripts. [Hamed et al., LREC 2020](https://aclanthology.org/2020.lrec-1.523/)

Radford and colleagues studied speech recognition trained on large quantities of multilingual weak supervision and evaluated transfer to benchmarks. This makes multilingual recognition a research direction worth examining. Model selection for TraceMate remains open. Local evidence would require a fixed model version, the original language mix and recognition errors broken down by language condition. [Radford et al., 2022 preprint](https://arxiv.org/abs/2212.04356)

### Connecting summaries to evidence

Zhong and colleagues’ QMSum frames a meeting summary as an answer to a particular query. Their locate-then-summarize approach first identifies relevant portions of a meeting. TraceMate asks a narrower practical question when proposing a task: which utterance supports the proposed commitment, owner or date? TraceMate's data model keeps each proposal's links to the transcript segments it cites so a reviewer can answer that question. QMSum evaluates query-focused summarization. Assignment correctness and approval behavior need separate checks in TraceMate. [Zhong et al., NAACL 2021](https://arxiv.org/abs/2104.05938)

**To extend.** Add primary studies on multi-device synchronization, overlapping speech and human review of action items. For each, record the data, setting and limitations before comparing a method with a project result.
