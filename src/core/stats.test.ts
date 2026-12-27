import test from 'node:test';
import assert from 'node:assert/strict';
import { computeActivityHeatmap } from './stats';
import type { RevlogEntry } from './schema';

test('computeActivityHeatmap assigns level 0 to empty days and higher levels to active days', () => {
  const studyDay = 20000;
  const revlog: RevlogEntry[] = [
    {
      id: 'r1',
      cardId: 'c1',
      noteId: 'n1',
      deckId: 'd1',
      rating: 3,
      prevState: 'review',
      nextState: 'review',
      prevIntervalDays: 4,
      nextIntervalDays: 10,
      prevEaseFactor: 2.5,
      nextEaseFactor: 2.5,
      elapsedMs: 3000,
      studyDay,
      timestamp: Date.now(),
      scheduler: 'sm2',
    },
  ];

  const days = computeActivityHeatmap(revlog, studyDay, 4, 2);
  const emptyDay = days.find((d) => d.studyDay === studyDay - 1)!;
  const activeDay = days.find((d) => d.studyDay === studyDay)!;

  assert.equal(emptyDay.count, 0);
  assert.equal(emptyDay.level, 0);
  assert.equal(activeDay.count, 1);
  assert.equal(activeDay.level, 1);
});
