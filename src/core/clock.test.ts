import test from 'node:test';
import assert from 'node:assert/strict';
import { formatInterval, getStudyDay, getYearMonth } from './clock';

test('getStudyDay respects rolloverHour at 04:00 local time', () => {
  const beforeRollover = new Date(2026, 11, 27, 2, 30, 0).getTime();
  const atRollover = new Date(2026, 11, 27, 4, 0, 0).getTime();
  const afterRollover = new Date(2026, 11, 27, 15, 0, 0).getTime();
  const prevAfternoon = new Date(2026, 11, 26, 15, 0, 0).getTime();

  assert.equal(getStudyDay(beforeRollover, 4), getStudyDay(prevAfternoon, 4));
  assert.equal(getStudyDay(atRollover, 4), getStudyDay(prevAfternoon, 4) + 1);
  assert.equal(getStudyDay(afterRollover, 4), getStudyDay(atRollover, 4));
});

test('getYearMonth formats shard key YYYY-MM', () => {
  const jan = new Date(2026, 0, 5, 12, 0, 0).getTime();
  const dec = new Date(2026, 11, 27, 12, 0, 0).getTime();
  assert.equal(getYearMonth(jan), '2026-01');
  assert.equal(getYearMonth(dec), '2026-12');
});

test('formatInterval formats minutes, hours, days, months, years in Russian', () => {
  assert.equal(formatInterval({ kind: 'minutes', value: 1 }), '1 мин');
  assert.equal(formatInterval({ kind: 'minutes', value: 10 }), '10 мин');
  assert.equal(formatInterval({ kind: 'minutes', value: 60 }), '1 ч');
  assert.equal(formatInterval({ kind: 'days', value: 4 }), '4 д');
  assert.equal(formatInterval({ kind: 'days', value: 45 }), '1.5 мес');
  assert.equal(formatInterval({ kind: 'days', value: 365 }), '1 г');
});
