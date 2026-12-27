import { formatInterval, getStudyDay, minutesToMs, type IntervalDescriptor } from '../clock';
import { createId } from '../id';
import type { CardState, Rating, RevlogEntry, Sm2Preset } from '../schema';
import {
  RATING_LABELS,
  type ApplyResult,
  type PreviewMap,
  type QueueCounts,
  type Scheduler,
  type SchedulerContext,
} from './types';

const MIN_EASE = 1.3;
const DEFAULT_LEARNING_STEPS = [1, 10];
const DEFAULT_RELEARNING_STEPS = [10];

interface TransitionPlan {
  nextState: CardState['state'];
  newOrder: number | null;
  learningDueTs: number | null;
  reviewDueDay: number | null;
  stepIndex: number;
  intervalDays: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  interval: IntervalDescriptor;
}

function normalizeSteps(steps: number[], fallback: number[]): number[] {
  const clean = steps.filter((s) => Number.isFinite(s) && s > 0);
  return clean.length > 0 ? clean : fallback;
}

function clampEase(ease: number): number {
  return Math.max(MIN_EASE, Math.round(ease * 1000) / 1000);
}

function clampDays(days: number, preset: Sm2Preset): number {
  const min = Math.max(1, Math.round(preset.minimumInterval || 1));
  const max = Math.max(min, Math.round(preset.maximumInterval || 3650));
  return Math.min(max, Math.max(min, Math.round(days)));
}

function applyFuzz(days: number, preset: Sm2Preset, rng?: () => number): number {
  if (!preset.fuzzEnabled || days < 3) {
    return clampDays(days, preset);
  }
  const randomValue = rng ? rng() : Math.random();
  let delta = 1;
  if (days < 7) {
    delta = 1;
  } else if (days < 30) {
    delta = Math.max(2, Math.round(days * 0.15));
  } else {
    delta = Math.max(4, Math.round(days * 0.05));
  }
  const offset = Math.round((randomValue * 2 - 1) * delta);
  return clampDays(days + offset, preset);
}

function computeHardLearningMinutes(steps: number[], stepIndex: number): number {
  const current = steps[stepIndex] ?? steps[0];
  if (stepIndex === 0) {
    if (steps.length > 1) {
      return (current + steps[1]) / 2;
    }
    return current * 1.5;
  }
  return current * 1.5;
}

function computeTransition(
  card: CardState,
  rating: Rating,
  ctx: SchedulerContext,
  useFuzz: boolean,
): TransitionPlan {
  const { preset, nowMs, studyDay } = ctx;
  const learningSteps = normalizeSteps(preset.learningSteps, DEFAULT_LEARNING_STEPS);
  const relearningSteps = normalizeSteps(preset.relearningSteps, DEFAULT_RELEARNING_STEPS);
  const currentEase = clampEase(card.easeFactor || preset.startingEase);
  const maybeFuzz = (days: number) =>
    useFuzz ? applyFuzz(days, preset, ctx.rng) : clampDays(days, preset);

  // === Новая карточка ===
  if (card.state === 'new') {
    if (rating === 1) {
      const mins = learningSteps[0];
      return {
        nextState: 'learning',
        newOrder: null,
        learningDueTs: nowMs + minutesToMs(mins),
        reviewDueDay: null,
        stepIndex: 0,
        intervalDays: 0,
        easeFactor: preset.startingEase,
        reps: card.reps + 1,
        lapses: card.lapses,
        interval: { kind: 'minutes', value: mins },
      };
    }
    if (rating === 2) {
      const mins = computeHardLearningMinutes(learningSteps, 0);
      return {
        nextState: 'learning',
        newOrder: null,
        learningDueTs: nowMs + minutesToMs(mins),
        reviewDueDay: null,
        stepIndex: 0,
        intervalDays: 0,
        easeFactor: preset.startingEase,
        reps: card.reps + 1,
        lapses: card.lapses,
        interval: { kind: 'minutes', value: mins },
      };
    }
    if (rating === 3) {
      if (learningSteps.length > 1) {
        const mins = learningSteps[1];
        return {
          nextState: 'learning',
          newOrder: null,
          learningDueTs: nowMs + minutesToMs(mins),
          reviewDueDay: null,
          stepIndex: 1,
          intervalDays: 0,
          easeFactor: preset.startingEase,
          reps: card.reps + 1,
          lapses: card.lapses,
          interval: { kind: 'minutes', value: mins },
        };
      }
      const days = maybeFuzz(preset.graduatingInterval);
      return {
        nextState: 'review',
        newOrder: null,
        learningDueTs: null,
        reviewDueDay: studyDay + days,
        stepIndex: 0,
        intervalDays: days,
        easeFactor: preset.startingEase,
        reps: card.reps + 1,
        lapses: card.lapses,
        interval: { kind: 'days', value: days },
      };
    }
    // rating === 4 (Легко)
    const days = maybeFuzz(preset.easyInterval);
    return {
      nextState: 'review',
      newOrder: null,
      learningDueTs: null,
      reviewDueDay: studyDay + days,
      stepIndex: 0,
      intervalDays: days,
      easeFactor: preset.startingEase,
      reps: card.reps + 1,
      lapses: card.lapses,
      interval: { kind: 'days', value: days },
    };
  }

  // === Обучение или переучивание ===
  if (card.state === 'learning' || card.state === 'relearning') {
    const isRelearn = card.state === 'relearning';
    const steps = isRelearn ? relearningSteps : learningSteps;
    const stepIdx = Math.max(0, Math.min(steps.length - 1, card.stepIndex));

    if (rating === 1) {
      const mins = steps[0];
      return {
        nextState: card.state,
        newOrder: null,
        learningDueTs: nowMs + minutesToMs(mins),
        reviewDueDay: null,
        stepIndex: 0,
        intervalDays: card.intervalDays,
        easeFactor: currentEase,
        reps: card.reps + 1,
        lapses: card.lapses,
        interval: { kind: 'minutes', value: mins },
      };
    }

    if (rating === 2) {
      const mins = computeHardLearningMinutes(steps, stepIdx);
      return {
        nextState: card.state,
        newOrder: null,
        learningDueTs: nowMs + minutesToMs(mins),
        reviewDueDay: null,
        stepIndex: stepIdx,
        intervalDays: card.intervalDays,
        easeFactor: currentEase,
        reps: card.reps + 1,
        lapses: card.lapses,
        interval: { kind: 'minutes', value: mins },
      };
    }

    if (rating === 3) {
      if (stepIdx + 1 < steps.length) {
        const nextStep = stepIdx + 1;
        const mins = steps[nextStep];
        return {
          nextState: card.state,
          newOrder: null,
          learningDueTs: nowMs + minutesToMs(mins),
          reviewDueDay: null,
          stepIndex: nextStep,
          intervalDays: card.intervalDays,
          easeFactor: currentEase,
          reps: card.reps + 1,
          lapses: card.lapses,
          interval: { kind: 'minutes', value: mins },
        };
      }
      const baseDays = isRelearn
        ? Math.max(preset.minimumInterval, card.intervalDays)
        : preset.graduatingInterval;
      const days = maybeFuzz(baseDays);
      return {
        nextState: 'review',
        newOrder: null,
        learningDueTs: null,
        reviewDueDay: studyDay + days,
        stepIndex: 0,
        intervalDays: days,
        easeFactor: currentEase,
        reps: card.reps + 1,
        lapses: card.lapses,
        interval: { kind: 'days', value: days },
      };
    }

    // rating === 4 (Легко)
    const baseDays = isRelearn
      ? Math.max(preset.minimumInterval, card.intervalDays) + 1
      : preset.easyInterval;
    const days = maybeFuzz(baseDays);
    return {
      nextState: 'review',
      newOrder: null,
      learningDueTs: null,
      reviewDueDay: studyDay + days,
      stepIndex: 0,
      intervalDays: days,
      easeFactor: currentEase,
      reps: card.reps + 1,
      lapses: card.lapses,
      interval: { kind: 'days', value: days },
    };
  }

  // === Повторение (review) ===
  const prevIvl = Math.max(1, card.intervalDays || 1);
  const daysOverdue =
    card.reviewDueDay !== null ? Math.max(0, studyDay - card.reviewDueDay) : 0;

  const rawHard = prevIvl * preset.hardIntervalMultiplier * preset.intervalModifier;
  const hardDays = Math.max(prevIvl + 1, Math.round(rawHard));

  const rawGood = (prevIvl + daysOverdue / 2) * currentEase * preset.intervalModifier;
  const goodDaysBase = Math.max(hardDays, Math.round(rawGood));

  const rawEasy =
    (prevIvl + daysOverdue) * currentEase * preset.easyBonus * preset.intervalModifier;
  const easyDaysBase = Math.max(goodDaysBase + 1, Math.round(rawEasy));

  if (rating === 1) {
    const mins = relearningSteps[0];
    const lapsedIvl = clampDays(
      Math.max(preset.minimumInterval, Math.round(prevIvl * preset.lapseNewInterval)),
      preset,
    );
    return {
      nextState: 'relearning',
      newOrder: null,
      learningDueTs: nowMs + minutesToMs(mins),
      reviewDueDay: null,
      stepIndex: 0,
      intervalDays: lapsedIvl,
      easeFactor: clampEase(currentEase - 0.2),
      reps: card.reps + 1,
      lapses: card.lapses + 1,
      interval: { kind: 'minutes', value: mins },
    };
  }

  if (rating === 2) {
    const days = maybeFuzz(hardDays);
    return {
      nextState: 'review',
      newOrder: null,
      learningDueTs: null,
      reviewDueDay: studyDay + days,
      stepIndex: 0,
      intervalDays: days,
      easeFactor: clampEase(currentEase - 0.15),
      reps: card.reps + 1,
      lapses: card.lapses,
      interval: { kind: 'days', value: days },
    };
  }

  if (rating === 3) {
    const days = maybeFuzz(goodDaysBase);
    return {
      nextState: 'review',
      newOrder: null,
      learningDueTs: null,
      reviewDueDay: studyDay + days,
      stepIndex: 0,
      intervalDays: days,
      easeFactor: currentEase,
      reps: card.reps + 1,
      lapses: card.lapses,
      interval: { kind: 'days', value: days },
    };
  }

  // rating === 4 (Легко)
  const days = maybeFuzz(easyDaysBase);
  return {
    nextState: 'review',
    newOrder: null,
    learningDueTs: null,
    reviewDueDay: studyDay + days,
    stepIndex: 0,
    intervalDays: days,
    easeFactor: clampEase(currentEase + 0.15),
    reps: card.reps + 1,
    lapses: card.lapses,
    interval: { kind: 'days', value: days },
  };
}

export class Sm2Scheduler implements Scheduler {
  readonly kind = 'sm2' as const;

  preview(card: CardState, ctx: SchedulerContext): PreviewMap {
    const ratings: Rating[] = [1, 2, 3, 4];
    const result = {} as PreviewMap;
    for (const rating of ratings) {
      const plan = computeTransition(card, rating, ctx, false);
      result[rating] = {
        rating,
        label: RATING_LABELS[rating],
        interval: plan.interval,
        formatted: formatInterval(plan.interval),
        nextState: plan.nextState,
      };
    }
    return result;
  }

  apply(card: CardState, rating: Rating, ctx: SchedulerContext): ApplyResult {
    const plan = computeTransition(card, rating, ctx, true);
    const nextCard: CardState = {
      ...card,
      state: plan.nextState,
      newOrder: plan.newOrder,
      learningDueTs: plan.learningDueTs,
      reviewDueDay: plan.reviewDueDay,
      stepIndex: plan.stepIndex,
      intervalDays: plan.intervalDays,
      easeFactor: plan.easeFactor,
      reps: plan.reps,
      lapses: plan.lapses,
      scheduler: 'sm2',
      lastReviewTs: ctx.nowMs,
      updatedAt: ctx.nowMs,
    };

    const revlogId = ctx.idGenerator ? ctx.idGenerator() : createId('rev');
    const revlogEntry: RevlogEntry = {
      id: revlogId,
      cardId: card.id,
      noteId: card.noteId,
      deckId: card.deckId,
      rating,
      prevState: card.state,
      nextState: plan.nextState,
      prevIntervalDays: card.intervalDays,
      nextIntervalDays: plan.intervalDays,
      prevEaseFactor: card.easeFactor,
      nextEaseFactor: plan.easeFactor,
      elapsedMs: Math.max(0, Math.round(ctx.elapsedMs ?? 0)),
      studyDay: ctx.studyDay,
      timestamp: ctx.nowMs,
      scheduler: 'sm2',
    };

    return {
      nextCard,
      revlogEntry,
      interval: plan.interval,
    };
  }
}

export const sm2Scheduler = new Sm2Scheduler();

// === Утилиты очередей и дневных лимитов ===

export function isBuriedForDay(card: CardState, studyDay: number): boolean {
  return card.buriedUntilDay !== null && card.buriedUntilDay >= studyDay;
}

export function isCardActive(card: CardState, studyDay: number): boolean {
  return !card.suspended && !isBuriedForDay(card, studyDay);
}

export function isLearningDue(
  card: CardState,
  nowMs: number,
  aheadMs = 20 * 60 * 1000,
): boolean {
  if (card.state !== 'learning' && card.state !== 'relearning') return false;
  if (card.learningDueTs === null) return true;
  return card.learningDueTs <= nowMs + aheadMs;
}

export function isReviewDueToday(card: CardState, studyDay: number): boolean {
  if (card.state !== 'review') return false;
  return card.reviewDueDay === null || card.reviewDueDay <= studyDay;
}

export interface DailyProgress {
  newStudiedToday: number;
  reviewsStudiedToday: number;
}

export function getDailyProgressForDeck(
  revlog: RevlogEntry[],
  deckIds: Set<string>,
  studyDay: number,
): DailyProgress {
  let newStudiedToday = 0;
  let reviewsStudiedToday = 0;
  const seenNewCards = new Set<string>();
  const seenReviewCards = new Set<string>();

  for (const entry of revlog) {
    if (entry.studyDay !== studyDay || !deckIds.has(entry.deckId)) continue;
    if (entry.prevState === 'new' && !seenNewCards.has(entry.cardId)) {
      seenNewCards.add(entry.cardId);
      newStudiedToday++;
    } else if (entry.prevState === 'review' && !seenReviewCards.has(entry.cardId)) {
      seenReviewCards.add(entry.cardId);
      reviewsStudiedToday++;
    }
  }
  return { newStudiedToday, reviewsStudiedToday };
}

export function computeQueueCounts(
  cards: CardState[],
  preset: Sm2Preset,
  progress: DailyProgress,
  nowMs: number,
  rolloverHour: number,
): QueueCounts {
  const studyDay = getStudyDay(nowMs, rolloverHour);
  let rawNew = 0;
  let learningCount = 0;
  let rawReview = 0;
  let suspendedCount = 0;

  for (const card of cards) {
    if (card.suspended) {
      suspendedCount++;
      continue;
    }
    if (isBuriedForDay(card, studyDay)) {
      continue;
    }
    if (card.state === 'new') {
      rawNew++;
    } else if (card.state === 'learning' || card.state === 'relearning') {
      learningCount++;
    } else if (isReviewDueToday(card, studyDay)) {
      rawReview++;
    }
  }

  const remainingNew = Math.max(0, preset.newCardsPerDay - progress.newStudiedToday);
  const remainingReviews = Math.max(0, preset.maxReviewsPerDay - progress.reviewsStudiedToday);

  const newCount = Math.min(rawNew, remainingNew);
  const reviewCount = Math.min(rawReview, remainingReviews);

  return {
    newCount,
    learningCount,
    reviewCount,
    totalDue: newCount + learningCount + reviewCount,
    totalCards: cards.length,
    suspendedCount,
  };
}

export interface StudyQueue {
  /** Карточки на обучении, срок которых уже наступил (или в окне learn-ahead) */
  learningDue: CardState[];
  /** Карточки на обучении, запланированные чуть позже в этой же сессии */
  learningUpcoming: CardState[];
  /** Карточки на повторение */
  reviews: CardState[];
  /** Новые карточки в порядке newOrder */
  newCards: CardState[];
}

export function buildStudyQueue(
  cards: CardState[],
  preset: Sm2Preset,
  progress: DailyProgress,
  nowMs: number,
  rolloverHour: number,
): StudyQueue {
  const studyDay = getStudyDay(nowMs, rolloverHour);
  const learningDue: CardState[] = [];
  const learningUpcoming: CardState[] = [];
  const reviewsAll: CardState[] = [];
  const newAll: CardState[] = [];

  for (const card of cards) {
    if (!isCardActive(card, studyDay)) continue;
    if (card.state === 'learning' || card.state === 'relearning') {
      if (card.learningDueTs === null || card.learningDueTs <= nowMs) {
        learningDue.push(card);
      } else {
        learningUpcoming.push(card);
      }
    } else if (isReviewDueToday(card, studyDay)) {
      reviewsAll.push(card);
    } else if (card.state === 'new') {
      newAll.push(card);
    }
  }

  learningDue.sort((a, b) => (a.learningDueTs ?? 0) - (b.learningDueTs ?? 0));
  learningUpcoming.sort((a, b) => (a.learningDueTs ?? 0) - (b.learningDueTs ?? 0));
  reviewsAll.sort((a, b) => (a.reviewDueDay ?? 0) - (b.reviewDueDay ?? 0));
  newAll.sort((a, b) => (a.newOrder ?? 0) - (b.newOrder ?? 0));

  const remainingNew = Math.max(0, preset.newCardsPerDay - progress.newStudiedToday);
  const remainingReviews = Math.max(0, preset.maxReviewsPerDay - progress.reviewsStudiedToday);

  return {
    learningDue,
    learningUpcoming,
    reviews: reviewsAll.slice(0, remainingReviews),
    newCards: newAll.slice(0, remainingNew),
  };
}

/**
 * Выбирает следующую карточку для показа:
 * 1) просроченные карточки обучения/переучивания
 * 2) повторения
 * 3) новые
 * 4) ближайшие learningUpcoming (learn-ahead), чтобы пользователь не ждал таймер в пустой сессии
 */
export function pickNextCard(queue: StudyQueue): {
  card: CardState | null;
  isAhead: boolean;
} {
  if (queue.learningDue.length > 0) {
    return { card: queue.learningDue[0], isAhead: false };
  }
  if (queue.reviews.length > 0) {
    return { card: queue.reviews[0], isAhead: false };
  }
  if (queue.newCards.length > 0) {
    return { card: queue.newCards[0], isAhead: false };
  }
  if (queue.learningUpcoming.length > 0) {
    return { card: queue.learningUpcoming[0], isAhead: true };
  }
  return { card: null, isAhead: false };
}

/**
 * Возвращает список соседних карточек той же заметки, которые нужно усыпить до следующего учебного дня.
 */
export function getSiblingsToBury(
  allCards: CardState[],
  reviewedCard: CardState,
  preset: Sm2Preset,
  studyDay: number,
): CardState[] {
  return allCards.filter((c) => {
    if (c.id === reviewedCard.id || c.noteId !== reviewedCard.noteId) return false;
    if (c.suspended || isBuriedForDay(c, studyDay)) return false;
    if (c.state === 'new' && preset.buryNewSiblings) return true;
    if (c.state === 'review' && preset.buryReviewSiblings) return true;
    return false;
  });
}

export function createInitialCardState(params: {
  id: string;
  noteId: string;
  deckId: string;
  templateOrdinal: number;
  newOrder: number;
  startingEase?: number;
  nowMs?: number;
}): CardState {
  const now = params.nowMs ?? Date.now();
  return {
    id: params.id,
    noteId: params.noteId,
    deckId: params.deckId,
    templateOrdinal: params.templateOrdinal,
    state: 'new',
    newOrder: params.newOrder,
    learningDueTs: null,
    reviewDueDay: null,
    stepIndex: 0,
    intervalDays: 0,
    easeFactor: params.startingEase ?? 2.5,
    reps: 0,
    lapses: 0,
    suspended: false,
    buriedUntilDay: null,
    scheduler: 'sm2',
    lastReviewTs: null,
    updatedAt: now,
  };
}
