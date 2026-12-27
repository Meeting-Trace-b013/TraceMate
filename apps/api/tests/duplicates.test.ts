import { describe, expect, it } from 'vitest';
import {
  findDuplicate,
  findProgressTask,
  normalizeTitle,
  titleOverlap,
} from '../src/modules/processing/duplicates.js';

/** The "same task" rule of ADR 035 (E5, Task 3.17). All titles are synthetic. */
describe('duplicate-task matching', () => {
  const owner = 'owner-id';
  const other = 'other-id';
  const task = (
    id: string,
    title: string,
    assigneeId = owner,
    status = 'todo',
  ) => ({
    id,
    title,
    assigneeId,
    status,
  });

  it('normalizes titles as tm-extract does', () => {
    expect(normalizeTitle('  Send the REPORT, please! ')).toBe(
      'send the report please',
    );
    expect(normalizeTitle('أرسل التقرير')).toBe(normalizeTitle('ارسل التقرير'));
    expect(normalizeTitle('مُراجعة الخطة')).toBe('مراجعه الخطه');
    expect(normalizeTitle('الصفحة ٣')).toBe('الصفحه 3');
  });

  it('finds the same work across an Arabic and an English meeting (ADR 041)', () => {
    const titles = { ar: 'مراجعة الـ login page', en: 'Review the login page' };
    const arabic = { ...task('a', titles.ar), titles };
    const item = (title: string, both: typeof titles | null = null) => ({
      type: 'task',
      title,
      titles: both,
      assigneeId: owner,
    });
    expect(findDuplicate(item('Review the login page'), [arabic])).toBe('a');
    expect(findDuplicate(item(titles.en, titles), [arabic])).toBe('a');
    expect(findDuplicate(item(titles.ar, titles), [task('b', titles.en)])).toBe(
      'b',
    );
    expect(findDuplicate(item('Fix the home screen'), [arabic])).toBeNull();
  });

  it('measures shared tokens against the longer title', () => {
    expect(titleOverlap('send the report', 'Send the report')).toBe(1);
    expect(titleOverlap('send the weekly report', 'send the report')).toBe(
      0.75,
    );
    expect(titleOverlap('', 'anything')).toBe(0);
  });

  it('links a task item to an open task of the same owner with the same or a close title', () => {
    const candidates = [
      task('a', 'Fix the login page'),
      task('b', 'Prepare the synthetic demo slides for the jury'),
    ];
    expect(
      findDuplicate(
        { type: 'task', title: 'fix the LOGIN page.', assigneeId: owner },
        candidates,
      ),
    ).toBe('a');
    expect(
      findDuplicate(
        {
          type: 'task',
          title: 'Prepare the synthetic demo slides for jury',
          assigneeId: owner,
        },
        candidates,
      ),
    ).toBe('b');
  });

  it('never links across owners, without an owner, for other types or below the threshold', () => {
    const candidates = [task('a', 'Fix the login page', other)];
    const item = { type: 'task', title: 'Fix the login page' };
    expect(findDuplicate({ ...item, assigneeId: owner }, candidates)).toBe(
      null,
    );
    expect(findDuplicate({ ...item, assigneeId: null }, candidates)).toBe(null);
    expect(
      findDuplicate(
        { ...item, type: 'decision', assigneeId: other },
        candidates,
      ),
    ).toBe(null);
    expect(
      findDuplicate(
        { type: 'task', title: 'Fix the signup page', assigneeId: other },
        candidates,
      ),
    ).toBe(null);
  });

  it('prefers an equal title, then the highest overlap, then the lowest ID', () => {
    const candidates = [
      task('c', 'send the final report today'),
      task('b', 'send the final report'),
      task('a', 'send the final report'),
    ];
    expect(
      findDuplicate(
        { type: 'task', title: 'Send the final report', assigneeId: owner },
        candidates.slice().sort((x, y) => x.id.localeCompare(y.id)),
      ),
    ).toBe('a');
  });

  describe('progress status suggestions (FR-029)', () => {
    const progress = (
      title: string,
      progressStatus: 'done' | 'in_progress' | 'blocked' | null = 'done',
      assigneeId: string | null = owner,
    ) => ({ type: 'progress', title, assigneeId, progressStatus });

    it("suggests the reported status for the owner's closest open task", () => {
      const candidates = [
        task('a', 'Build the login page'),
        task('b', 'Write the synthetic supplier comparison sheet'),
      ];
      expect(
        findProgressTask(
          progress('Finished the supplier comparison sheet'),
          candidates,
        ),
      ).toEqual({ taskId: 'b', status: 'done' });
      expect(
        findProgressTask(
          progress('Started the login page', 'in_progress'),
          candidates,
        ),
      ).toEqual({ taskId: 'a', status: 'in_progress' });
    });

    it('suggests nothing across owners, without a status, for other types, below the threshold or for the same status', () => {
      const candidates = [task('a', 'Build the login page', owner, 'done')];
      expect(
        findProgressTask(progress('Built the login page'), candidates),
      ).toBe(null);
      const open = [task('a', 'Build the login page')];
      expect(
        findProgressTask(progress('Built the login page', 'done', other), open),
      ).toBe(null);
      expect(
        findProgressTask(progress('Built the login page', null), open),
      ).toBe(null);
      expect(
        findProgressTask(
          { ...progress('Build the login page'), type: 'task' },
          open,
        ),
      ).toBe(null);
      expect(findProgressTask(progress('Bought new headphones'), open)).toBe(
        null,
      );
    });
  });
});
