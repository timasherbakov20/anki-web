import type { CardState, Rating, RevlogEntry, SchedulerKind, Sm2Preset } from '../schema';
import type { IntervalDescriptor } from '../clock';

export interface SchedulerContext {
  nowMs: number;
  rolloverHour: number;
  studyDay: number;
  preset: Sm2Preset;
  elapsedMs?: number;
  /** Источник случайности [0, 1) для fuzzing (можно переопределить в тестах) */
  rng?: () => number;
  /** Генератор идентификаторов для revlog */
  idGenerator?: () => string;
}

export interface PreviewOption {
  rating: Rating;
  label: string;
  interval: IntervalDescriptor;
  formatted: string;
  nextState: CardState['state'];
}

export type PreviewMap = Record<Rating, PreviewOption>;

export interface ApplyResult {
  nextCard: CardState;
  revlogEntry: RevlogEntry;
  interval: IntervalDescriptor;
}

export interface Scheduler {
  readonly kind: SchedulerKind;
  preview(card: CardState, ctx: SchedulerContext): PreviewMap;
  apply(card: CardState, rating: Rating, ctx: SchedulerContext): ApplyResult;
}

export interface QueueCounts {
  newCount: number;
  learningCount: number;
  reviewCount: number;
  totalDue: number;
  totalCards: number;
  suspendedCount: number;
}

export const RATING_LABELS: Record<Rating, string> = {
  1: 'Снова',
  2: 'Трудно',
  3: 'Хорошо',
  4: 'Легко',
};
