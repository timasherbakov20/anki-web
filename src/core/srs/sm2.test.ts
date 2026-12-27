import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SM2_PRESET } from '../schema';
import { getStudyDay } from '../clock';
import {
  buildStudyQueue,
  createInitialCardState,
  getSiblingsToBury,
  sm2Scheduler,
} from './sm2';

const nowMs = new Date(2026, 11, 27, 12, 0, 0).getTime();
const studyDay = getStudyDay(nowMs, 4);

test('SM-2 preview returns 4 accurate intervals without mutating card', () => {
  const card = createInitialCardState({
    id: 'c1',
    noteId: 'n1',
    deckId: 'd1',
    templateOrdinal: 0,
    newOrder: 1,
    nowMs,
  });

  const snapshot = JSON.stringify(card);
  const preview = sm2Scheduler.preview(card, {
    nowMs,
    rolloverHour: 4,
    studyDay,
    preset: DEFAULT_SM2_PRESET,
  });

  assert.equal(preview[1].formatted, '1 мин');
  assert.equal(preview[2].formatted, '5.5 мин'.replace('5.5', '6'));
  assert.equal(preview[3].formatted, '10 мин');
  assert.equal(preview[4].formatted, '4 д');
  assert.equal(JSON.stringify(card), snapshot);
});

test('SM-2 keeps scheduling fields separated across new -> learning -> review -> relearning', () => {
  let card = createInitialCardState({
    id: 'c1',
    noteId: 'n1',
    deckId: 'd1',
    templateOrdinal: 0,
    newOrder: 5,
    nowMs,
  });

  // New -> Good -> learning (step 1, learningDueTs set, reviewDueDay null)
  const r1 = sm2Scheduler.apply(card, 3, {
    nowMs,
    rolloverHour: 4,
    studyDay,
    preset: DEFAULT_SM2_PRESET,
    rng: () => 0.5,
  });
  card = r1.nextCard;
  assert.equal(card.state, 'learning');
  assert.equal(card.newOrder, null);
  assert.notEqual(card.learningDueTs, null);
  assert.equal(card.reviewDueDay, null);

  // Learning step 1 -> Good -> graduates to review (reviewDueDay set, learningDueTs null)
  const r2 = sm2Scheduler.apply(card, 3, {
    nowMs: nowMs + 10 * 60_000,
    rolloverHour: 4,
    studyDay,
    preset: DEFAULT_SM2_PRESET,
    rng: () => 0.5,
  });
  card = r2.nextCard;
  assert.equal(card.state, 'review');
  assert.equal(card.learningDueTs, null);
  assert.equal(card.reviewDueDay, studyDay + 1);
  assert.equal(card.intervalDays, 1);

  // Review -> Again -> relearning (ease reduced by 0.2, lapses incremented)
  const r3 = sm2Scheduler.apply(card, 1, {
    nowMs: nowMs + 86_400_000,
    rolloverHour: 4,
    studyDay: studyDay + 1,
    preset: DEFAULT_SM2_PRESET,
    rng: () => 0.5,
  });
  card = r3.nextCard;
  assert.equal(card.state, 'relearning');
  assert.equal(card.reviewDueDay, null);
  assert.notEqual(card.learningDueTs, null);
  assert.equal(card.lapses, 1);
  assert.equal(card.easeFactor, 2.3);
});

test('SM-2 ease factor clamps at 1.3 and respects sibling burying', () => {
  const card = {
    ...createInitialCardState({
      id: 'c1',
      noteId: 'n1',
      deckId: 'd1',
      templateOrdinal: 0,
      newOrder: 0,
      nowMs,
    }),
    state: 'review' as const,
    newOrder: null,
    reviewDueDay: studyDay,
    intervalDays: 10,
    easeFactor: 1.35,
  };

  const sibling = createInitialCardState({
    id: 'c2',
    noteId: 'n1',
    deckId: 'd1',
    templateOrdinal: 1,
    newOrder: 2,
    nowMs,
  });

  const res = sm2Scheduler.apply(card, 1, {
    nowMs,
    rolloverHour: 4,
    studyDay,
    preset: DEFAULT_SM2_PRESET,
    rng: () => 0.5,
  });
  assert.equal(res.nextCard.easeFactor, 1.3);

  const toBury = getSiblingsToBury([card, sibling], card, DEFAULT_SM2_PRESET, studyDay);
  assert.equal(toBury.length, 1);
  assert.equal(toBury[0].id, 'c2');
});

test('buildStudyQueue enforces daily new/review limits', () => {
  const cards = [
    createInitialCardState({ id: 'n1', noteId: 'no1', deckId: 'd1', templateOrdinal: 0, newOrder: 1, nowMs }),
    createInitialCardState({ id: 'n2', noteId: 'no2', deckId: 'd1', templateOrdinal: 0, newOrder: 2, nowMs }),
    createInitialCardState({ id: 'n3', noteId: 'no3', deckId: 'd1', templateOrdinal: 0, newOrder: 3, nowMs }),
  ];

  const queue = buildStudyQueue(
    cards,
    { ...DEFAULT_SM2_PRESET, newCardsPerDay: 2 },
    { newStudiedToday: 1, reviewsStudiedToday: 0 },
    nowMs,
    4,
  );
  assert.equal(queue.newCards.length, 1);
  assert.equal(queue.newCards[0].id, 'n1');
});
