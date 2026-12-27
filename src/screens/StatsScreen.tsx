import React, { useMemo, useState } from 'react';
import {
  computeActivityHeatmap,
  computeLoadForecast,
  computeRetentionBreakdown,
  computeTodayStats,
} from '../core';
import { useApp } from '../state/AppContext';

export const StatsScreen: React.FC = () => {
  const { meta, cards, revlog, getCurrentStudyDay } = useApp();
  const [horizon, setHorizon] = useState<7 | 30>(7);
  const [hoveredDay, setHoveredDay] = useState<{ label: string; count: number } | null>(null);

  const rolloverHour = meta?.settings.rolloverHour ?? 4;
  const studyDay = getCurrentStudyDay();

  const today = useMemo(() => computeTodayStats(revlog, studyDay), [revlog, studyDay]);
  const forecast = useMemo(
    () => computeLoadForecast(cards, studyDay, rolloverHour, horizon),
    [cards, studyDay, rolloverHour, horizon],
  );
  const heatmap = useMemo(
    () => computeActivityHeatmap(revlog, studyDay, rolloverHour, 12),
    [revlog, studyDay, rolloverHour],
  );
  const retention = useMemo(
    () => computeRetentionBreakdown(revlog, studyDay),
    [revlog, studyDay],
  );

  const maxForecast = Math.max(1, ...forecast.map((d) => d.count));

  // Group heatmap into 12 columns of 7 days
  const heatmapWeeks = useMemo(() => {
    const cols: Array<typeof heatmap> = [];
    for (let i = 0; i < heatmap.length; i += 7) {
      cols.push(heatmap.slice(i, i + 7));
    }
    return cols;
  }, [heatmap]);

  const totalRatings = Math.max(1, retention.totalReviews);
  const ratingBars = [
    { label: 'Снова', count: retention.againCount, color: 'var(--rate-again)' },
    { label: 'Трудно', count: retention.hardCount, color: 'var(--rate-hard)' },
    { label: 'Хорошо', count: retention.goodCount, color: 'var(--rate-good)' },
    { label: 'Легко', count: retention.easyCount, color: 'var(--rate-easy)' },
  ];

  return (
    <div className="animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <header>
        <h1
          style={{
            margin: 0,
            fontSize: 'clamp(1.65rem, 2.5vw, 2.1rem)',
            fontWeight: 700,
            letterSpacing: '-0.025em',
          }}
        >
          Статистика
        </h1>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
          Сводка рассчитана локально по журналу повторений (revlog).
        </p>
      </header>

      {/* Top 4-column Summary Strip */}
      <section
        aria-label="Сводка за сегодня"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 12,
        }}
      >
        <div className="surface-card" style={{ padding: 18 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Повторено сегодня</div>
          <div className="tnum" style={{ fontSize: 28, fontWeight: 700, marginTop: 6 }}>
            {today.reviewedCount}
          </div>
          <div className="tnum" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            новых: {today.newCount} · {today.totalMinutes} мин
          </div>
        </div>

        <div className="surface-card" style={{ padding: 18 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Серия дней</div>
          <div className="tnum" style={{ fontSize: 28, fontWeight: 700, marginTop: 6 }}>
            {retention.streakDays}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            дней подряд
          </div>
        </div>

        <div className="surface-card" style={{ padding: 18 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Retention (7 дней)</div>
          <div className="tnum" style={{ fontSize: 28, fontWeight: 700, marginTop: 6, color: 'var(--srs-review)' }}>
            {retention.last7DaysPercent !== null ? `${retention.last7DaysPercent}%` : '—'}
          </div>
          <div className="tnum" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            за 30 д: {retention.last30DaysPercent !== null ? `${retention.last30DaysPercent}%` : '—'}
          </div>
        </div>

        <div className="surface-card" style={{ padding: 18 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Всего записей</div>
          <div className="tnum" style={{ fontSize: 28, fontWeight: 700, marginTop: 6 }}>
            {retention.totalReviews}
          </div>
          <div className="tnum" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            в базе: {cards.length} карт.
          </div>
        </div>
      </section>

      {/* Forecast SVG Bar Chart */}
      <section className="surface-card" style={{ padding: 20 }} aria-labelledby="forecast-heading">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div>
            <h2 id="forecast-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
              Прогноз нагрузки
            </h2>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Сколько карточек придётся повторить в ближайшие {horizon} дней
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Горизонт прогноза"
            style={{
              display: 'inline-flex',
              backgroundColor: 'var(--bg-surface-subtle)',
              padding: 3,
              borderRadius: 10,
              gap: 2,
            }}
          >
            {([7, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                role="tab"
                aria-selected={horizon === days}
                onClick={() => setHorizon(days)}
                style={{
                  minHeight: 34,
                  padding: '0 14px',
                  borderRadius: 8,
                  border: horizon === days ? '1px solid var(--border-subtle)' : '1px solid transparent',
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                  backgroundColor: horizon === days ? 'var(--bg-surface)' : 'transparent',
                  color: horizon === days ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                {days} дней
              </button>
            ))}
          </div>
        </div>

        <div style={{ width: '100%', overflowX: 'auto' }}>
          <svg
            viewBox={`0 0 640 162`}
            role="img"
            aria-label={`Столбчатая диаграмма прогноза повторений на ${horizon} дней`}
            style={{ width: '100%', height: 'auto', minWidth: horizon === 30 ? 460 : 300, display: 'block' }}
          >
            {/* Subtle horizontal guide lines */}
            {[0, 0.5, 1].map((frac) => {
              const y = 128 - frac * 100;
              return (
                <line
                  key={frac}
                  x1={16}
                  x2={624}
                  y1={y}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeWidth={1}
                />
              );
            })}

            {forecast.map((d, idx) => {
              const slotW = 608 / forecast.length;
              const barW = Math.max(6, Math.min(44, slotW * 0.58));
              const x = 16 + idx * slotW + (slotW - barW) / 2;
              const barH = d.count > 0 ? Math.max(6, (d.count / maxForecast) * 100) : 2;
              const y = 128 - barH;
              const showLabel =
                horizon === 7 || idx === 0 || idx === forecast.length - 1 || idx % 5 === 0;
              return (
                <g key={d.studyDay}>
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={Math.min(6, barW / 2)}
                    fill={
                      d.count === 0
                        ? 'var(--bg-surface-subtle)'
                        : d.overdue
                          ? 'var(--srs-learning)'
                          : 'var(--accent)'
                    }
                  >
                    <title>{`${d.label}: ${d.count}${d.overdue ? ' (есть просроченные)' : ''}`}</title>
                  </rect>
                  {d.count > 0 && (horizon === 7 || idx % 3 === 0) && (
                    <text
                      x={x + barW / 2}
                      y={y - 6}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="600"
                      fill="var(--text-secondary)"
                      className="tnum"
                    >
                      {d.count}
                    </text>
                  )}
                  {showLabel && (
                    <text
                      x={x + barW / 2}
                      y={150}
                      textAnchor="middle"
                      fontSize="11"
                      fill="var(--text-muted)"
                    >
                      {d.offset === 0 ? 'Сег' : d.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </section>

      {/* Bottom 2-column Row: Heatmap + Retention */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="surface-card lg:col-span-7" style={{ padding: 20 }} aria-labelledby="heatmap-heading">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 14 }}>
            <h2 id="heatmap-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
              Активность за 12 недель
            </h2>
            <span className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {hoveredDay ? `${hoveredDay.label}: ${hoveredDay.count} повт.` : 'Наведите или нажмите на клетку'}
            </span>
          </div>

          <div style={{ width: '100%', overflowX: 'auto' }}>
            <svg
              viewBox="0 0 384 128"
              role="img"
              aria-label="Тепловая карта активности за последние 12 недель"
              style={{ width: '100%', maxWidth: 520, height: 'auto', display: 'block' }}
            >
              {heatmapWeeks.map((week, wIdx) =>
                week.map((day, dIdx) => (
                  <rect
                    key={day.studyDay}
                    x={wIdx * 32 + 2}
                    y={dIdx * 18 + 2}
                    width={24}
                    height={14}
                    rx={4}
                    fill={`var(--heat-${day.level})`}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredDay({ label: day.label, count: day.count })}
                    onClick={() => setHoveredDay({ label: day.label, count: day.count })}
                  >
                    <title>{`${day.label}: ${day.count} повторений`}</title>
                  </rect>
                )),
              )}
            </svg>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, fontSize: 12, color: 'var(--text-muted)' }}>
            <span>Меньше</span>
            {[0, 1, 2, 3, 4].map((lvl) => (
              <span
                key={lvl}
                aria-hidden="true"
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 3,
                  backgroundColor: `var(--heat-${lvl})`,
                  display: 'inline-block',
                }}
              />
            ))}
            <span>Больше</span>
          </div>
        </section>

        <section className="surface-card lg:col-span-5" style={{ padding: 20 }} aria-labelledby="retention-heading">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 14 }}>
            <h2 id="retention-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
              Оценки и Retention
            </h2>
            <span className="tnum" style={{ fontSize: 13, fontWeight: 700, color: 'var(--srs-review)' }}>
              {retention.overallPercent !== null ? `${retention.overallPercent}%` : '—'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {ratingBars.map((bar) => {
              const pct = Math.round((bar.count / totalRatings) * 100);
              return (
                <div key={bar.label} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div className="tnum" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{bar.label}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {bar.count} ({pct}%)
                    </span>
                  </div>
                  <div
                    style={{
                      height: 8,
                      borderRadius: 99,
                      backgroundColor: 'var(--bg-surface-subtle)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${pct}%`,
                        borderRadius: 99,
                        backgroundColor: bar.color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
