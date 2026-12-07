import { useMemo, useState } from 'react';
import { addDays, fmtClock, fmtPace, fmtShort, fmtWeekday, fromKey, toKey } from '../plan/dates';
import { getSession } from '../plan/plan';
import { fmtKm, type LogBook, type RunLog } from '../log/log';
import {
  LOAD_ZONES,
  fmtEffect,
  fmtHours,
  importable,
  loadSeries,
  loadZone,
  readiness,
  runDays,
  type RunDay,
} from '../garmin/analysis';
import type { GDay, GarminSnapshot } from '../garmin/types';
import { useGarmin } from '../garmin/useGarmin';
import { StatusIcon } from './RunLog';
import { SleepChart } from './SleepChart';
import { TimeChart } from './TimeChart';

interface Props {
  logs: LogBook;
  onOpen: (key: string) => void;
  onSave: (key: string, entry: RunLog) => void;
  onImport: (entries: Record<string, RunLog>) => number;
}

const LOAD_WEEKS = 12;
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

export function GarminSection({ logs, onOpen, onSave, onImport }: Props) {
  const { state, refresh, unlock, lock, hasPasscode } = useGarmin();

  return (
    <section className="block garmin" id="garmin" aria-labelledby="garmin-title">
      <div className="block__head">
        <h2 className="block__title" id="garmin-title">
          From your watch
        </h2>
        <p className="block__lead">
          Recovery, training load and runs from Garmin Connect, checked against the plan. Your API keys stay on the
          server; the page only sees the numbers.
        </p>
      </div>

      {state.status === 'locked' && <PasscodeForm wrong={state.wrong} onUnlock={unlock} />}

      <div className="gsync" role="status" hidden={state.status === 'locked'}>
        <span className={`gsync__dot gsync__dot--${state.status}`} aria-hidden="true" />
        <span className="gsync__text">
          {state.status === 'loading' && 'Loading from Garmin…'}
          {state.status === 'ready' &&
            (state.refreshing
              ? 'Fetching from Garmin and saving to Supabase…'
              : `Garmin data from ${TIME.format(new Date(state.data.fetchedAt))}`)}
          {state.status === 'off' && 'Garmin not connected'}
          {state.status === 'error' && 'Couldn’t load Garmin data'}
        </span>
        {state.status === 'ready' && !state.refreshing && state.data.supabase?.ok && (
          <span className="gsync__saved">
            <StatusIcon ok />
            Saved to Supabase: {state.data.supabase.saved} activities
            {state.data.supabase.added > 0 ? `, ${state.data.supabase.added} new` : ', none new'}
          </span>
        )}
        {(state.status === 'ready' || state.status === 'error') && (
          <button
            className="btn btn--ink gsync__btn"
            onClick={refresh}
            disabled={state.status === 'ready' && state.refreshing}
          >
            {state.status === 'ready' && state.refreshing ? 'Syncing…' : 'Sync my runs'}
          </button>
        )}
        {state.status === 'ready' && hasPasscode() && (
          <button className="glog__use gsync__lock" onClick={lock}>
            Lock on this device
          </button>
        )}
      </div>

      {state.status === 'ready' && state.error && <p className="gnote gnote--warn">{state.error}</p>}
      {state.status === 'ready' && state.data.supabase && !state.data.supabase.ok && (
        <p className="gnote gnote--warn">Not saved to Supabase. {state.data.supabase.message}</p>
      )}
      {state.status === 'ready' && state.data.missing.length > 0 && (
        <p className="gnote">Garmin didn’t return {state.data.missing.join(', ')} this time. Try Sync now in a minute.</p>
      )}
      {(state.status === 'off' || state.status === 'error') && (
        <div className="dash__empty">
          <p>{state.message}</p>
        </div>
      )}
      {state.status === 'loading' && <div className="gskeleton" aria-hidden="true" />}

      {state.status === 'ready' && <GarminBody data={state.data} logs={logs} onOpen={onOpen} onSave={onSave} onImport={onImport} />}
    </section>
  );
}

function PasscodeForm({ wrong, onUnlock }: { wrong: boolean; onUnlock: (code: string) => void }) {
  const [code, setCode] = useState('');
  return (
    <form
      className="gpass"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onUnlock(code);
      }}
    >
      <label className="gpass__label" htmlFor="gpass">
        Your Garmin data is private. Enter your passcode to see it on this device.
      </label>
      <div className="gpass__row">
        <input
          id="gpass"
          className="field__input gpass__input"
          type="password"
          autoComplete="current-password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? 'gpass-err' : undefined}
        />
        <button className="btn btn--ink" type="submit" disabled={!code.trim()}>
          Unlock
        </button>
      </div>
      {wrong && (
        <p className="field__err" id="gpass-err" role="alert">
          That passcode isn’t right. Try again.
        </p>
      )}
      <p className="gpass__hint">It’s remembered on this device until you lock it again.</p>
    </form>
  );
}

function GarminBody({ data, logs, onOpen, onSave, onImport }: { data: GarminSnapshot } & Props) {
  const days = data.days;
  const todaySession = getSession(data.today);
  const ready = useMemo(() => readiness(days, todaySession), [days, todaySession]);

  return (
    <>
      {ready && <ReadinessCard ready={ready} sessionTitle={todaySession && todaySession.type !== 'rest' ? todaySession.title : null} />}
      <RecoveryStats days={days} />

      <div className="ggrid">
        <HrvChart days={days} />
        <SleepChart days={days} />
      </div>

      <h3 className="dash__h">Training load</h3>
      <TrainingLoad data={data} />

      <h3 className="dash__h">Garmin runs against the plan</h3>
      <RunsTable data={data} logs={logs} onOpen={onOpen} onSave={onSave} onImport={onImport} />
    </>
  );
}

// ───────────────────────────── Readiness ─────────────────────────────

function ReadinessCard({ ready, sessionTitle }: { ready: NonNullable<ReturnType<typeof readiness>>; sessionTitle: string | null }) {
  const d = fromKey(ready.date);
  return (
    <div className={`gready gready--${ready.level}`}>
      <div className="gready__eyebrow">
        Morning check · {fmtWeekday(d)} {fmtShort(d)}
        {sessionTitle && <> · today: {sessionTitle}</>}
      </div>
      <p className="gready__head">
        <StatusIcon ok={ready.level === 'go'} />
        {ready.headline}
      </p>
      {ready.reasons.length > 0 && (
        <ul className="gready__why">
          {ready.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      <p className="gready__foot">
        Based on last night’s HRV and sleep, resting heart rate against your 4-week average, and Body Battery. It’s a
        rule of thumb: how your legs feel on the warm-up still counts.
      </p>
    </div>
  );
}

// ───────────────────────────── Recovery ─────────────────────────────

const avg = (xs: (number | undefined)[]) => {
  const v = xs.filter((x): x is number => x !== undefined);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined;
};

const QUALITY: Record<string, string> = { EXCELLENT: 'Excellent', GOOD: 'Good', FAIR: 'Fair', POOR: 'Poor' };
const HRV_STATUS: Record<string, string> = {
  BALANCED: 'Balanced',
  UNBALANCED: 'Unbalanced',
  LOW: 'Low',
  POOR: 'Poor',
};

function RecoveryStats({ days }: { days: GDay[] }) {
  const lastSleep = [...days].reverse().find((d) => d.sleep);
  const lastHrv = [...days].reverse().find((d) => d.hrv?.lastNight);
  const today = days[days.length - 1];
  const rhrAvg = avg(days.slice(0, -1).map((d) => d.restingHr));
  const rhrDiff = today?.restingHr && rhrAvg ? Math.round(today.restingHr - rhrAvg) : null;
  const yesterday = days[days.length - 2];

  return (
    <dl className="dash dash--5">
      <div className="dash__stat">
        <dt>Sleep</dt>
        <dd>
          {lastSleep?.sleep?.score ?? '–'}
          <small> score</small>
        </dd>
        <p>
          {lastSleep?.sleep
            ? `${fmtHours(lastSleep.sleep.totalSec)} asleep${lastSleep.sleep.quality ? `, ${QUALITY[lastSleep.sleep.quality] ?? lastSleep.sleep.quality}` : ''}`
            : 'no sleep recorded'}
        </p>
      </div>
      <div className="dash__stat">
        <dt>HRV last night</dt>
        <dd>
          {lastHrv?.hrv?.lastNight ?? '–'}
          <small> ms</small>
        </dd>
        <p>
          {lastHrv?.hrv
            ? `${HRV_STATUS[lastHrv.hrv.status ?? ''] ?? 'Usual'} range ${lastHrv.hrv.low}–${lastHrv.hrv.high}`
            : 'no HRV recorded'}
        </p>
      </div>
      <div className="dash__stat">
        <dt>Resting HR</dt>
        <dd>
          {today?.restingHr ?? '–'}
          <small> bpm</small>
        </dd>
        <p>
          {rhrDiff === null
            ? '4-week average not ready'
            : rhrDiff === 0
              ? 'same as your 4-week average'
              : `${Math.abs(rhrDiff)} ${rhrDiff > 0 ? 'above' : 'below'} your 4-week average`}
        </p>
      </div>
      <div className="dash__stat">
        <dt>Body Battery</dt>
        <dd>
          {today?.bodyBatteryHigh ?? '–'}
          <small> high</small>
        </dd>
        <p>{today?.bodyBatteryLatest !== undefined ? `${today.bodyBatteryLatest} now` : 'no reading yet today'}</p>
      </div>
      <div className="dash__stat">
        <dt>Stress yesterday</dt>
        <dd>
          {yesterday?.stressAvg ?? '–'}
          <small> avg</small>
        </dd>
        <p>{yesterday?.steps !== undefined ? `${yesterday.steps.toLocaleString('en-GB')} steps` : 'Garmin scale 0–100'}</p>
      </div>
    </dl>
  );
}

function HrvChart({ days }: { days: GDay[] }) {
  return (
    <TimeChart
      title="Overnight HRV against your usual range"
      dates={days.map((d) => d.date)}
      series={[
        { key: 'night', label: 'Last night', color: 'var(--lsd)', values: days.map((d) => d.hrv?.lastNight ?? null), dots: true },
        { key: 'week', label: '7-day average', color: 'var(--tlr)', values: days.map((d) => d.hrv?.weeklyAvg ?? null) },
      ]}
      band={{ label: 'Usual range', lo: days.map((d) => d.hrv?.low ?? null), hi: days.map((d) => d.hrv?.high ?? null) }}
      fmt={(v) => `${Math.round(v)} ms`}
      ariaLabel={`Line chart of overnight heart-rate variability over ${days.length} nights, with Garmin's usual range shaded. The table below lists every night.`}
    />
  );
}

// ───────────────────────────── Training load ─────────────────────────────

function TrainingLoad({ data }: { data: GarminSnapshot }) {
  const series = useMemo(() => {
    const from = toKey(addDays(fromKey(data.today), -LOAD_WEEKS * 7 + 1));
    return loadSeries(data.activities, from, data.today);
  }, [data]);
  const now = series[series.length - 1];
  const zone = now?.ratio !== null && now ? loadZone(now.ratio) : null;
  const z = zone ? LOAD_ZONES[zone] : null;

  const vo2 = data.vo2;
  const vo2Now = vo2[vo2.length - 1];
  const vo2Then = vo2.find((v) => v.date >= toKey(addDays(fromKey(data.today), -90)));
  const vo2Dates = useMemo(() => {
    if (!vo2.length) return [];
    const out: string[] = [];
    for (let d = fromKey(vo2[0].date); toKey(d) <= data.today; d = addDays(d, 1)) out.push(toKey(d));
    return out;
  }, [vo2, data.today]);
  const vo2ByDate = new Map(vo2.map((v) => [v.date, v.value]));
  const rhr = data.days;

  return (
    <>
      <dl className="dash">
        <div className="dash__stat">
          <dt>Load, last 7 days</dt>
          <dd>{now?.acute ?? '–'}</dd>
          <p>4-week weekly average {now?.chronic ?? '–'}</p>
        </div>
        <div className="dash__stat">
          <dt>Acute : chronic</dt>
          <dd>{now?.ratio?.toFixed(2) ?? '–'}</dd>
          {z ? (
            <p className={`gzone ${z.ok ? 'is-on' : 'is-off'}`}>
              <StatusIcon ok={z.ok} />
              {z.label}
            </p>
          ) : (
            <p>not enough history yet</p>
          )}
        </div>
        <div className="dash__stat">
          <dt>VO2max (running)</dt>
          <dd>{vo2Now ? vo2Now.value.toFixed(1) : '–'}</dd>
          <p>
            {vo2Now && vo2Then && vo2Then !== vo2Now
              ? `${vo2Now.value >= vo2Then.value ? '+' : ''}${(vo2Now.value - vo2Then.value).toFixed(1)} in 3 months`
              : 'Garmin estimate'}
          </p>
        </div>
        <div className="dash__stat">
          <dt>Fitness age</dt>
          <dd>{data.fitnessAge?.fitnessAge ?? '–'}</dd>
          <p>{data.fitnessAge ? `you are ${data.fitnessAge.age}` : 'Garmin estimate'}</p>
        </div>
      </dl>
      {z && <p className="gload__text">{z.text}</p>}

      <TimeChart
        title={`Training load over ${LOAD_WEEKS} weeks: this week against your 4-week average`}
        dates={series.map((p) => p.date)}
        series={[
          { key: 'acute', label: 'Last 7 days', color: 'var(--speed)', values: series.map((p) => p.acute) },
          { key: 'chronic', label: '4-week average', color: 'var(--lsd)', values: series.map((p) => p.chronic) },
        ]}
        band={{
          label: 'Productive range',
          lo: series.map((p) => (p.chronic ? Math.round(p.chronic * 0.8) : null)),
          hi: series.map((p) => (p.chronic ? Math.round(p.chronic * 1.3) : null)),
        }}
        fmt={(v) => String(Math.round(v))}
        zero
        height={250}
        extra={(i) => {
          const p = series[i];
          return p.ratio === null ? null : `Ratio ${p.ratio.toFixed(2)} · ${LOAD_ZONES[loadZone(p.ratio)].label}`;
        }}
        ariaLabel={`Line chart of training load over ${LOAD_WEEKS} weeks: the rolling 7-day load against the 4-week weekly average, with the productive range shaded. The table below lists every day.`}
      />
      <p className="gfoot">
        Load = minutes in each heart-rate zone × the zone number (Edwards TRIMP), using your Garmin zones
        {data.hrZones ? ` (zone 1 from ${data.hrZones.floors[0]} bpm, zone 5 from ${data.hrZones.floors[4]} bpm)` : ''}.
        Garmin’s own training-load figure isn’t available through its Personal API.
      </p>

      <div className="ggrid">
        <TimeChart
          title="VO2max estimate"
          dates={vo2Dates}
          series={[{ key: 'vo2', label: 'VO2max', color: 'var(--lsd)', values: vo2Dates.map((d) => vo2ByDate.get(d) ?? null), dots: true }]}
          fmt={(v) => v.toFixed(1)}
          height={200}
          ariaLabel="Line chart of Garmin's running VO2max estimate over six months. The table below lists every reading."
        />
        <TimeChart
          title="Resting heart rate"
          dates={rhr.map((d) => d.date)}
          series={[{ key: 'rhr', label: 'Resting HR', color: 'var(--speed)', values: rhr.map((d) => d.restingHr ?? null), dots: true }]}
          fmt={(v) => `${Math.round(v)}`}
          height={200}
          ariaLabel={`Line chart of resting heart rate over ${rhr.length} days. The table below lists every day.`}
        />
      </div>
    </>
  );
}

// ───────────────────────────── Runs vs plan ─────────────────────────────

const SHOW = 10;

function RunsTable({ data, logs, onOpen, onSave, onImport }: { data: GarminSnapshot } & Props) {
  const [showAll, setShowAll] = useState(false);
  const [msg, setMsg] = useState('');
  const rows = useMemo(() => runDays(data.activities, logs), [data, logs]);
  const toImport = useMemo(() => importable(rows), [rows]);
  const n = Object.keys(toImport).length;
  const visible = showAll ? rows : rows.slice(0, SHOW);

  if (!rows.length) {
    return (
      <div className="dash__empty">
        <p>No runs on Garmin since the plan started. They’ll show up here after your next sync.</p>
      </div>
    );
  }

  const doImport = () => {
    const added = onImport(toImport);
    setMsg(`Added ${added} ${added === 1 ? 'run' : 'runs'} to your training log. The weekly chart above now includes them.`);
  };

  return (
    <>
      <div className="gimport">
        <p>
          {n
            ? `${n} planned ${n === 1 ? 'run is' : 'runs are'} on Garmin but not in your training log yet. Adding them fills the log and the weekly distance chart; runs you already logged are left alone.`
            : 'Every planned run on Garmin is in your training log.'}
        </p>
        <button className="btn btn--ink" onClick={doImport} disabled={!n}>
          {n ? `Add ${n} ${n === 1 ? 'run' : 'runs'} to the log` : 'Log is up to date'}
        </button>
        <p className="dash__msg" role="status">
          {msg}
        </p>
      </div>

      <div className="tablewrap">
        <table className="runs runs--garmin">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Planned</th>
              <th scope="col" className="num">
                Garmin
              </th>
              <th scope="col" className="num">
                Pace
              </th>
              <th scope="col" className="num">
                Avg HR
              </th>
              <th scope="col">Against the plan</th>
              <th scope="col">Training log</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <RunRow key={r.date} r={r} onOpen={onOpen} onSave={onSave} />
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > SHOW && (
        <button className="btn btn--ghost dash__more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${rows.length} days`}
        </button>
      )}
    </>
  );
}

function RunRow({ r, onOpen, onSave }: { r: RunDay; onOpen: (key: string) => void; onSave: (key: string, entry: RunLog) => void }) {
  const d = fromKey(r.date);
  const g = r.garmin;
  const parts = r.runs.length > 1 ? `${r.runs.length} runs: ${r.runs.map((a) => `${fmtKm(a.km)}`).join(' + ')} km` : null;
  const effect = fmtEffect(r.runs.reduce((a, b) => (b.km > a.km ? b : a)).effect);
  return (
    <tr className={r.session ? '' : 'is-missed'}>
      <th scope="row">
        <button className="runs__day" onClick={() => onOpen(r.date)}>
          {fmtWeekday(d)} {fmtShort(d)}
        </button>
      </th>
      <td>
        {r.session ? (
          <>
            {r.session.title}
            <span className="runs__plan">{fmtKm(r.session.km)} km planned</span>
          </>
        ) : (
          <span className="runs__missed">{r.planNote}</span>
        )}
      </td>
      <td className="num">
        {fmtKm(g.km)} km · {fmtClock(g.sec)}
        {(parts || effect) && <span className="runs__plan">{parts ?? effect}</span>}
      </td>
      <td className="num">{g.km > 0 ? fmtPace(g.sec / g.km) : '–'}</td>
      <td className="num">{g.hr ?? '–'}</td>
      <td>
        {r.check ? (
          <span className={`runs__check ${r.check.onPlan ? 'is-on' : 'is-off'}`} title={r.check.lines.map((l) => l.text).join('\n')}>
            <StatusIcon ok={r.check.onPlan} />
            {r.check.tag}
          </span>
        ) : (
          <span className="runs__missed">Extra run</span>
        )}
      </td>
      <td>
        {!r.session ? (
          <span className="runs__missed">–</span>
        ) : !r.logged ? (
          <span className="runs__missed">Not logged</span>
        ) : r.logMatches ? (
          <span className="glog">In log</span>
        ) : (
          <button
            className="glog__use"
            onClick={() => onSave(r.date, { ...r.logged!, km: g.km, sec: g.sec, ...(g.hr ? { hr: g.hr } : {}) })}
            title={`Your log says ${fmtKm(r.logged.km)} km in ${fmtClock(r.logged.sec)}. Replace with Garmin's numbers? Feel and notes are kept.`}
          >
            Use Garmin numbers
          </button>
        )}
      </td>
    </tr>
  );
}
