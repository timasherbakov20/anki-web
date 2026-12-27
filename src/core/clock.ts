const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;

/**
 * Возвращает номер учебного дня от локальной эпохи с учётом часа смены суток (rolloverHour).
 * Например, при rolloverHour = 4 время 02:30 вторника относится ещё к понедельнику.
 */
export function getStudyDay(timestampMs: number, rolloverHour = 4): number {
  const date = new Date(timestampMs);
  date.setHours(date.getHours() - clampRolloverHour(rolloverHour));
  const localMidnightUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.floor(localMidnightUtc / MS_PER_DAY);
}

/**
 * Возвращает Unix ms начала указанного учебного дня в локальной таймзоне.
 */
export function getStudyDayStartMs(studyDay: number, rolloverHour = 4): number {
  const utc = new Date(studyDay * MS_PER_DAY);
  const localStart = new Date(
    utc.getUTCFullYear(),
    utc.getUTCMonth(),
    utc.getUTCDate(),
    clampRolloverHour(rolloverHour),
    0,
    0,
    0,
  );
  return localStart.getTime();
}

export function clampRolloverHour(hour: number): number {
  if (!Number.isFinite(hour)) return 4;
  return Math.max(0, Math.min(23, Math.floor(hour)));
}

/**
 * Возвращает ключ месяца YYYY-MM для шардирования revlog.
 */
export function getYearMonth(timestampMs: number): string {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function minutesToMs(minutes: number): number {
  return Math.max(0, minutes) * MS_PER_MINUTE;
}

export interface IntervalDescriptor {
  kind: 'minutes' | 'days';
  value: number;
}

export function formatInterval(interval: IntervalDescriptor): string {
  if (interval.kind === 'minutes') {
    const mins = Math.max(1, Math.round(interval.value));
    if (mins < 60) {
      return `${mins} мин`;
    }
    if (mins < 1440) {
      const hours = mins / 60;
      return Number.isInteger(hours) ? `${hours} ч` : `${hours.toFixed(1)} ч`;
    }
    return formatDays(mins / 1440);
  }
  return formatDays(interval.value);
}

export function formatDays(days: number): string {
  const d = Math.max(1, Math.round(days));
  if (d < 30) {
    return `${d} д`;
  }
  if (d < 365) {
    const months = d / 30;
    return months >= 10 ? `${Math.round(months)} мес` : `${formatDecimal(months)} мес`;
  }
  const years = d / 365;
  return `${formatDecimal(years)} г`;
}

function formatDecimal(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const SHORT_MONTHS_RU = [
  'янв',
  'фев',
  'мар',
  'апр',
  'май',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];

export function formatStudyDayLabel(studyDay: number, rolloverHour = 4): string {
  const ts = getStudyDayStartMs(studyDay, rolloverHour);
  const d = new Date(ts);
  return `${d.getDate()} ${SHORT_MONTHS_RU[d.getMonth()]}`;
}

export function formatStudyDayFull(studyDay: number, rolloverHour = 4): string {
  const ts = getStudyDayStartMs(studyDay, rolloverHour);
  const d = new Date(ts);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}
