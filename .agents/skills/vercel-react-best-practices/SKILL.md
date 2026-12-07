---
name: vercel-react-best-practices
description: Use for TraceMate renderer React changes that affect component state, effects, subscriptions, event handlers or asynchronous loading.
---

# React best practices for TraceMate

Review only the relevant pattern:

- [Calculate derived state during rendering](references/rerender-derived-state-no-effect.md)
- [Put interaction logic in event handlers](references/rerender-move-effect-to-event.md)
- [Keep non-rendered transient values in refs](references/rerender-use-ref-transient-values.md)
- [Run independent asynchronous operations together](references/async-parallel.md)

Keep actual UI state declarative and preserve effect cleanup and existing request dependencies. Keep permissions, tokens and network access behind the existing Electron boundaries. Use React patterns that apply to a Vite renderer.
