# Synthetic Google Meet fixtures

These pages are hand-written for the Task 2.15 content-script tests. They copy only the control attributes that Meet is publicly observed to use: `aria-label`, `data-is-muted`, keyboard hints such as `(ctrl + d)`, `data-participant-id` on video tiles, and lists, menus and dialogs for the People panel and host controls. They contain no captured page content, names or meeting data.

Meet changes its markup without notice. When the live page differs, update the label table in [`src/meet/labels.ts`](../../src/meet/labels.ts) and these fixtures together, then repeat the manual check in the [test strategy](../../../../docs/TEST_STRATEGY.md#browser-extension-task-215).
