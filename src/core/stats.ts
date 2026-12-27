import { formatStudyDayLabel } from './clock';
import type { CardState, RevlogEntry } from './schema';

export interface TodayStats {
  reviewedCount: number;
  newCount: number;
  againCount: number;
  totalMinutes: number;
  retentionPercent: number | null;
}

export interface ForecastDay {
  studyDay: number;
  offset: number;
  label: string;
  count: number;
  overdue: boolean;
}

export interface HeatmapDay {
  studyDay: number;
  label: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface RetentionBreakdown {
  totalReviews: number;
  passedReviews: number;
  againCount: number;
  hardCount: number;
  goodCount: number;
  easyCount: number;
  overallPercent: number | null;
  last7DaysPercent: number | null;
  last30DaysPercent: number | null;
  streakDays: number;
}

export function computeTodayStats(revlog: RevlogEntry[], studyDay: number): TodayStats {
  const today = revlog.filter((r) => r.studyDay === studyDay);
  const newCards = new Set<string>();
  let againCount = 0;
  let totalMs = 0;
  let matureTotal = 0;
  let maturePassed = 0;

  for (const r of today) {
    if (r.prevState === 'new') newCards.add(r.cardId);
    if (r.rating === 1) againCount++;
    totalMs += Math.min(r.elapsedMs, 60_000);
    if (r.prevState === 'review') {
      matureTotal++;
      if (r.rating >= 2) maturePassed++;
    }
  }

  return {
    reviewedCount: today.length,
    newCount: newCards.size,
    againCount,
    totalMinutes: Math.round((totalMs / 60_000) * 10) / 10,
    retentionPercent:
      matureTotal > 0 ? Math.round((maturePassed / matureTotal) * 100) : null,
  };
}

export function computeLoadForecast(
  cards: CardState[],
  studyDay: number,
  rolloverHour: number,
  horizonDays: 7 | 30,
): ForecastDay[] {
  const counts = new Map<number, number>();
  let overdueCount = 0;

  for (const c of cards) {
    if (c.suspended) continue;
    if (c.state === 'review' && c.reviewDueDay !== null) {
      if (c.reviewDueDay < studyDay) {
        overdueCount++;
      } else if (c.reviewDueDay < studyDay + horizonDays) {
        const offset = c.reviewDueDay - studyDay;
        counts.set(offset, (counts.get(offset) ?? 0) + 1);
      }
    } else if (c.state === 'learning' || c.state === 'relearning') {
      counts.set(0, (counts.get(0) ?? 0) + 1);
    }
  }

  const days: ForecastDay[] = [];
  for (let offset = 0; offset < horizonDays; offset++) {
    const day = studyDay + offset;
    const base = counts.get(offset) ?? 0;
    days.push({
      studyDay: day,
      offset,
      label: offset === 0 ? 'Сегодня' : formatStudyDayLabel(day, rolloverHour),
      count: offset === 0 ? base + overdueCount : base,
      overdue: offset === 0 && overdueCount > 0,
    });
  }
  return days;
}

export function computeActivityHeatmap(
  revlog: RevlogEntry[],
  studyDay: number,
  rolloverHour: number,
  weeks = 12,
): HeatmapDay[] {
  const byDay = new Map<number, number>();
  for (const r of revlog) {
    byDay.set(r.studyDay, (byDay.get(r.studyDay) ?? 0) + 1);
  }

  const totalDays = weeks * 7;
  const startDay = studyDay - totalDays + 1;
  const result: HeatmapDay[] = [];

  for (let i = 0; i < totalDays; i++) {
    const day = startDay + i;
    const count = byDay.get(day) ?? 0;
    let level: HeatmapDay['level'] = 0;
    if (count <= 0) level = 0;
    else if (count <= 3) level = 1;
    else if (count <= 8) level = 2;
    else if (count <= 16) level = 3;
    else level = 4;

    result.push({
      studyDay: day,
      label: formatStudyDayLabel(day, rolloverHour),
      count,
      level,
    });
  }
  return result;
}

function calcRetentionPercent(entries: RevlogEntry[]): number | null {
  const reviews = entries.filter((e) => e.prevState === 'review');
  if (reviews.length === 0) return null;
  const passed = reviews.filter((e) => e.rating >= 2).length;
  return Math.round((passed / reviews.length) * 100);
}

export function computeRetentionBreakdown(
  revlog: RevlogEntry[],
  studyDay: number,
): RetentionBreakdown {
  let againCount = 0;
  let hardCount = 0;
  let goodCount = 0;
  let easyCount = 0;
  const activeDays = new Set<number>();

  for (const r of revlog) {
    activeDays.add(r.studyDay);
    if (r.rating === 1) againCount++;
    else if (r.rating === 2) hardCount++;
    else if (r.rating === 3) goodCount++;
    else easyCount++;
  }

  const totalReviews = revlog.length;
  const passedReviews = hardCount + goodCount + easyCount;

  // Серия дней подряд (включая сегодня или вчера)
  let streakDays = 0;
  let cursor = activeDays.has(studyDay) ? studyDay : studyDay - 1;
  while (activeDays.has(cursor)) {
    streakDays++;
    cursor--;
  }

  const last7 = revlog.filter((r) => r.studyDay >= studyDay - 6);
  const last30 = revlog.filter((r) => r.studyDay >= studyDay - 29);

  return {
    totalReviews,
    passedReviews,
    againCount,
    hardCount,
    goodCount,
    easyCount,
    overallPercent: calcRetentionPercent(revlog),
    last7DaysPercent: calcRetentionPercent(last7),
    last30DaysPercent: calcRetentionPercent(last30),
    streakDays,
  };
}
