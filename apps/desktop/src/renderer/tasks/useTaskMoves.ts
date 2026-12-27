import type { Task, TaskStatus } from '@tracemate/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { newRequestId } from '../services/request-id';
import { handleFailure, type TaskOutcome } from './TaskDialogs';

/**
 * Moves a card to another column at once and saves it (FR-030). The card shows
 * the revision its change will get, so it stays in place only until the list
 * holds that revision: another person's newer change always wins. A change the
 * server did not take puts the card back.
 */
export function useTaskMoves(
  controller: AuthController,
  outcome: TaskOutcome & { onFailed: (task: Task, message: string) => void },
) {
  const [moved, setMoved] = useState<ReadonlyMap<string, Task>>(new Map());
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const sending = useRef(new Set<string>());

  function show(id: string, task: Task | null) {
    setMoved((previous) => {
      const next = new Map(previous);
      if (task) next.set(id, task);
      else next.delete(id);
      return next;
    });
  }

  async function move(task: Task, status: TaskStatus) {
    if (status === task.status || sending.current.has(task.id)) return;
    sending.current.add(task.id);
    setSaving(new Set(sending.current));
    show(task.id, { ...task, status, revision: task.revision + 1 });
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.updateTask(task.id, {
        expectedRevision: task.revision,
        status,
        requestId: newRequestId(),
      }),
    );
    sending.current.delete(task.id);
    setSaving(new Set(sending.current));
    show(task.id, result.ok ? result.value : null);
    if (result.ok) outcome.onSaved(result.value);
    else
      handleFailure(result.error, outcome, { reset: () => undefined }, (text) =>
        outcome.onFailed(task, text),
      );
  }

  const current = useCallback(
    (task: Task) => {
      const own = moved.get(task.id);
      return own && own.revision > task.revision ? own : task;
    },
    [moved],
  );

  return { move, saving, current };
}

/**
 * Which card is being dragged with the pointer. The drag can end without its
 * own event, when another person's change replaces the card, so any pointer
 * movement afterwards ends it too: none is sent while a drag runs.
 */
export function useTaskDrag() {
  const [dragged, setDragged] = useState<Task | null>(null);
  const [over, setOver] = useState<TaskStatus | null>(null);
  const end = useCallback(() => {
    setDragged(null);
    setOver(null);
  }, []);
  useEffect(() => {
    if (!dragged) return;
    window.addEventListener('pointermove', end);
    window.addEventListener('dragend', end);
    return () => {
      window.removeEventListener('pointermove', end);
      window.removeEventListener('dragend', end);
    };
  }, [dragged, end]);
  return { dragged, over, start: setDragged, setOver, end };
}
