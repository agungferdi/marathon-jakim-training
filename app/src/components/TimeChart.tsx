import { useState } from 'react';
import { fmtShort, fromKey } from '../plan/dates';
import { useWidth } from '../useWidth';

export interface ChartSeries {
  key: string;
  label: string;
  /** CSS colour (a var() token) */
  color: string;
  values: (number | null)[];
  /** draw a marker on every point (sparse data) */
  dots?: boolean;
}

interface Props {
  title: string;
  /** one date key per x position, oldest first */
  dates: string[];
  series: ChartSeries[];
  /** shaded range drawn behind the lines */
  band?: { label: string; lo: (number | null)[]; hi: (number | null)[] };
  fmt: (v: number) => string;
  ariaLabel: string;
  height?: number;
  /** start the y axis at zero instead of fitting the data */
  zero?: boolean;
  /** extra lines in the tooltip for the hovered date */
  extra?: (i: number) => string | null;
}

const PAD = { top: 16, right: 64, bottom: 28, left: 40 };

/** Points to an SVG path, breaking the line where values are missing. */
function linePath(xs: number[], ys: (number | null)[]) {
  let d = '';
  let pen = false;
  ys.forEach((y, i) => {
    if (y === null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${xs[i].toFixed(1)},${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** Shaded band between two edges, broken where either edge is missing. */
function bandPath(xs: number[], lo: (number | null)[], hi: (number | null)[]) {
  const runs: number[][] = [];
  let cur: number[] = [];
  xs.forEach((_, i) => {
    if (lo[i] === null || hi[i] === null) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push(i);
  });
  if (cur.length) runs.push(cur);
  return runs
    .map((r) => {
      const top = r.map((i) => `${xs[i].toFixed(1)},${hi[i]!.toFixed(1)}`);
      const bot = [...r].reverse().map((i) => `${xs[i].toFixed(1)},${lo[i]!.toFixed(1)}`);
      return `M${top.join('L')}L${bot.join('L')}Z`;
    })
    .join('');
}

function niceStep(range: number, target: number) {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

/** A date-axis line chart with an optional range band, a crosshair tooltip, and end labels. */
export function TimeChart({ title, dates, series, band, fmt, ariaLabel, height = 220, zero, extra }: Props) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const all = [
    ...series.flatMap((s) => s.values),
    ...(band ? [...band.lo, ...band.hi] : []),
  ].filter((v): v is number => v !== null);
  const hasData = series.some((s) => s.values.some((v) => v !== null));
  let lo = zero ? 0 : Math.min(...all);
  let hi = Math.max(...all);
  if (!all.length) [lo, hi] = [0, 1];
  if (hi === lo) [lo, hi] = [lo - 1, hi + 1];
  const step = niceStep(hi - lo, 4);
  const yMin = zero ? 0 : Math.floor(lo / step) * step;
  const yMax = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = yMin; t <= yMax + step / 2; t += step) ticks.push(Math.round(t * 100) / 100);

  const plotW = W - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const n = dates.length;
  const x = (i: number) => PAD.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => PAD.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const xs = dates.map((_, i) => x(i));
  const ys = (vals: (number | null)[]) => vals.map((v) => (v === null ? null : y(v)));

  // date labels: about one per 110px, always including the last date
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 110))));
  const labelAt = dates.map((_, i) => (n - 1 - i) % every === 0);

  // end labels: last value of each series, nudged apart if they collide
  const ends = series
    .map((s) => {
      let i = s.values.length - 1;
      while (i >= 0 && s.values[i] === null) i--;
      return i < 0 ? null : { s, i, y: y(s.values[i]!) };
    })
    .filter((e): e is NonNullable<typeof e> => !!e)
    .sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 15) ends[k].y = ends[k - 1].y + 15;

  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const i = Math.round(((px - PAD.left) / plotW) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };

  return (
    <figure className="chart gchart">
      <figcaption className="chart__cap">
        <span className="chart__title">{title}</span>
        <span className="chart__legend">
          {series.length > 1 &&
            series.map((s) => (
              <span key={s.key} className="lg" style={{ ['--c' as string]: s.color }}>
                {s.label}
              </span>
            ))}
          {band && <span className="lg lg--band">{band.label}</span>}
        </span>
      </figcaption>

      <div className="chart__plot" ref={ref}>
        {!hasData ? (
          <p className="gchart__empty">No data from Garmin for this period yet.</p>
        ) : (
          <svg
            width={W}
            height={height}
            role="img"
            aria-label={ariaLabel}
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={() => setHover(null)}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line className={t === yMin ? 'chart__axis' : 'chart__grid'} x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} />
                <text className="chart__tick" x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
                  {fmt(t)}
                </text>
              </g>
            ))}
            {dates.map((d, i) =>
              labelAt[i] ? (
                <text key={d} className="chart__tick" x={x(i)} y={height - 8} textAnchor={i === n - 1 ? 'end' : 'middle'}>
                  {fmtShort(fromKey(d))}
                </text>
              ) : null,
            )}

            {band && <path className="gchart__band" d={bandPath(xs, ys(band.lo), ys(band.hi))} />}

            {series.map((s) => (
              <g key={s.key} style={{ ['--c' as string]: s.color }}>
                <path className="gchart__line" d={linePath(xs, ys(s.values))} />
                {s.dots &&
                  s.values.map((v, i) =>
                    v === null ? null : <circle key={i} className="gchart__pt" cx={x(i)} cy={y(v)} r={3} />,
                  )}
              </g>
            ))}

            {series.length > 1 &&
              ends.map((e) => (
                <text key={e.s.key} className="chart__direct" x={x(e.i) + 8} y={e.y + 4}>
                  {e.s.label}
                </text>
              ))}

            {hover !== null && (
              <g className="chart__cross">
                <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} />
                {series.map((s) =>
                  s.values[hover] === null ? null : (
                    <circle
                      key={s.key}
                      className="chart__dot"
                      style={{ fill: s.color }}
                      cx={x(hover)}
                      cy={y(s.values[hover]!)}
                      r={4.5}
                    />
                  ),
                )}
              </g>
            )}
          </svg>
        )}

        {hover !== null && hasData && (
          <div className="chart__tip" role="presentation" style={{ left: Math.min(Math.max(x(hover), 90), W - 90), top: -6 }}>
            <span className="chart__tipkm">{fmtShort(fromKey(dates[hover]))}</span>
            {series.map((s) => (
              <span key={s.key} className="tiprow" style={{ ['--c' as string]: s.color }}>
                {s.label}: <strong>{s.values[hover] === null ? 'no data' : fmt(s.values[hover]!)}</strong>
              </span>
            ))}
            {band && band.lo[hover] !== null && band.hi[hover] !== null && (
              <span>
                {band.label}: {fmt(band.lo[hover]!)}–{fmt(band.hi[hover]!)}
              </span>
            )}
            {extra?.(hover) && <span>{extra(hover)}</span>}
          </div>
        )}
      </div>

      <details className="chart__table">
        <summary>Show the numbers</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              {series.map((s) => (
                <th key={s.key} scope="col">
                  {s.label}
                </th>
              ))}
              {band && <th scope="col">{band.label}</th>}
            </tr>
          </thead>
          <tbody>
            {[...dates.keys()].reverse().map((i) =>
              series.every((s) => s.values[i] === null) ? null : (
                <tr key={dates[i]}>
                  <th scope="row">{fmtShort(fromKey(dates[i]))}</th>
                  {series.map((s) => (
                    <td key={s.key}>{s.values[i] === null ? '–' : fmt(s.values[i]!)}</td>
                  ))}
                  {band && (
                    <td>{band.lo[i] === null || band.hi[i] === null ? '–' : `${fmt(band.lo[i]!)}–${fmt(band.hi[i]!)}`}</td>
                  )}
                </tr>
              ),
            )}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
