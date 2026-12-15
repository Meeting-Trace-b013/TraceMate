import { describe, expect, it } from 'vitest';
import {
  findDuplicate,
  normalizeTitle,
  titleOverlap,
} from '../src/modules/processing/duplicates.js';

/** The "same task" rule of ADR 035 (E5, Task 3.17). All titles are synthetic. */
describe('duplicate-task matching', () => {
  const owner = 'owner-id';
  const other = 'other-id';
  const task = (id: string, title: string, assigneeId = owner) => ({
    id,
    title,
    assigneeId,
  });

  it('normalizes titles as tm-extract does', () => {
    expect(normalizeTitle('  Send the REPORT, please! ')).toBe(
      'send the report please',
    );
    expect(normalizeTitle('أرسل التقرير')).toBe(normalizeTitle('ارسل التقرير'));
    expect(normalizeTitle('مُراجعة الخطة')).toBe('مراجعه الخطه');
    expect(normalizeTitle('الصفحة ٣')).toBe('الصفحه 3');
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
});
