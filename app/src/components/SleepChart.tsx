import { useState } from 'react';
import { fmtShort, fmtWeekday, fromKey } from '../plan/dates';
import { fmtHours } from '../garmin/analysis';
import type { GDay } from '../garmin/types';
import { useWidth } from '../useWidth';

const H = 230;
const PAD = { top: 16, right: 8, bottom: 28, left: 40 };
const GAP = 1.5; // surface gap between stacked segments

/** Stage order from the baseline up. Colours checked with the dataviz palette validator (all pass). */
export const STAGES = [
  { key: 'deepSec', label: 'Deep', color: 'var(--lsd)' },
  { key: 'lightSec', label: 'Light', color: 'var(--easy)' },
  { key: 'remSec', label: 'REM', color: 'var(--tlr)' },
  { key: 'awakeSec', label: 'Awake', color: 'var(--speed)' },
] as const;

const TARGET_H = 8;

/** Hours asleep per night, stacked by stage, with an 8-hour reference line. */
export function SleepChart({ days }: { days: GDay[] }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const nights = days.map((d) => d.sleep);
  const topH = Math.max(TARGET_H, ...nights.map((s) => (s ? (s.totalSec + s.awakeSec) / 3600 : 0)));
  const yMax = Math.ceil(topH / 2) * 2;
  const ticks = Array.from({ length: yMax / 2 + 1 }, (_, i) => i * 2);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / days.length;
  const barW = Math.max(3, Math.min(18, slot * 0.62));
  const y = (h: number) => PAD.top + plotH - (h / yMax) * plotH;
  const sx = (i: number) => PAD.left + i * slot + (slot - barW) / 2;
  const every = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(plotW / 90))));

  const h = hover === null ? null : days[hover];
  const scored = nights.filter((s) => s?.score !== undefined);
  const avgScore = scored.length ? Math.round(scored.reduce((a, s) => a + s!.score!, 0) / scored.length) : null;

  return (
    <figure className="chart gchart">
      <figcaption className="chart__cap">
        <span className="chart__title">
          Sleep per night{avgScore !== null && <span className="gchart__sub"> · average score {avgScore}</span>}
        </span>
        <span className="chart__legend">
          {STAGES.map((s) => (
            <span key={s.key} className="lg lg--box" style={{ ['--c' as string]: s.color }}>
              {s.label}
            </span>
          ))}
        </span>
      </figcaption>

      <div className="chart__plot" ref={ref}>
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`Stacked bar chart of sleep stages for the last ${days.length} nights${avgScore !== null ? `, average sleep score ${avgScore}` : ''}. The table below lists every night.`}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line className={t ? 'chart__grid' : 'chart__axis'} x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
              <text className="chart__tick" x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
                {t ? `${t} h` : '0'}
              </text>
            </g>
          ))}
          <line className="gchart__ref" x1={PAD.left} x2={W - PAD.right} y1={y(TARGET_H)} y2={y(TARGET_H)} />

          {days.map((d, i) => {
            const s = d.sleep;
            let acc = 0;
            return (
              <g key={d.date} className={hover === i ? 'sl is-hover' : 'sl'}>
                {s &&
                  STAGES.map((st, k) => {
                    const hrs = s[st.key] / 3600;
                    if (hrs <= 0) return null;
                    const y0 = y(acc);
                    acc += hrs;
                    const y1 = y(acc);
                    const isTop = STAGES.slice(k + 1).every((n) => s[n.key] <= 0);
                    const hgt = Math.max(0, y0 - y1 - (k > 0 ? GAP : 0));
                    return (
                      <rect key={st.key} x={sx(i)} y={y1} width={barW} height={hgt} rx={isTop ? 2 : 0} style={{ fill: st.color }} />
                    );
                  })}
                {i % every === (days.length - 1) % every && (
                  <text className="chart__tick" x={sx(i) + barW / 2} y={H - 8} textAnchor={i === days.length - 1 ? 'end' : 'middle'}>
                    {fmtShort(fromKey(d.date))}
                  </text>
                )}
                <rect
                  x={PAD.left + i * slot}
                  y={PAD.top}
                  width={slot}
                  height={plotH}
                  fill="transparent"
                  onPointerEnter={() => setHover(i)}
                  onPointerDown={() => setHover(i)}
                />
              </g>
            );
          })}
          <text className="chart__direct" x={W - PAD.right} y={y(TARGET_H) - 6} textAnchor="end">
            8 h
          </text>
        </svg>

        {h && (
          <div
            className="chart__tip"
            role="presentation"
            style={{ left: Math.min(Math.max(sx(hover!) + barW / 2, 90), W - 90), top: -6 }}
          >
            <span className="chart__tipkm">
              Night to {fmtWeekday(fromKey(h.date))} {fmtShort(fromKey(h.date))}
            </span>
            {h.sleep ? (
              <>
                <span>
                  <strong>{fmtHours(h.sleep.totalSec)}</strong> asleep
                  {h.sleep.score !== undefined && `, score ${h.sleep.score}`}
                </span>
                {STAGES.map((st) => (
                  <span key={st.key} className="tiprow tiprow--box" style={{ ['--c' as string]: st.color }}>
                    {st.label}: {fmtHours(h.sleep![st.key])}
                  </span>
                ))}
              </>
            ) : (
              <span>No sleep recorded</span>
            )}
          </div>
        )}
      </div>

      <details className="chart__table">
        <summary>Show the numbers</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Night to</th>
              <th scope="col">Score</th>
              <th scope="col">Asleep</th>
              {STAGES.map((s) => (
                <th key={s.key} scope="col">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...days].reverse().map((d) =>
              d.sleep ? (
                <tr key={d.date}>
                  <th scope="row">{fmtShort(fromKey(d.date))}</th>
                  <td>{d.sleep.score ?? '–'}</td>
                  <td>{fmtHours(d.sleep.totalSec)}</td>
                  {STAGES.map((s) => (
                    <td key={s.key}>{fmtHours(d.sleep![s.key])}</td>
                  ))}
                </tr>
              ) : null,
            )}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
