// What the dashboard computes from the Garmin snapshot: training load, plan matching, readiness.
import { addDays, fromKey, toKey } from '../plan/dates';
import { PLAN_START, getSession, type Session } from '../plan/plan';
import { checkRun, isLoggable, type CheckResult, type LogBook, type RunLog } from '../log/log';
import type { GActivity, GDay } from './types';

// ───────────────────────────── Training load ─────────────────────────────
//
// Garmin's Personal API has no training-load or training-status endpoint, so load is
// computed here with Edwards' TRIMP: minutes in each HR zone × the zone number (1–5).
// Acute = last 7 days. Chronic = last 28 days ÷ 4, so both are "per week" on one axis.

export const trimp = (a: Pick<GActivity, 'zoneSec'>) =>
  a.zoneSec.reduce((sum, sec, i) => sum + (sec / 60) * (i + 1), 0);

export interface LoadPoint {
  date: string;
  /** load of that single day */
  day: number;
  acute: number;
  chronic: number;
  /** acute ÷ chronic; null until there is chronic load to compare with */
  ratio: number | null;
}

export function loadSeries(activities: GActivity[], from: string, to: string): LoadPoint[] {
  const daily = new Map<string, number>();
  for (const a of activities) daily.set(a.date, (daily.get(a.date) ?? 0) + trimp(a));
  const sumBack = (end: Date, days: number) => {
    let s = 0;
    for (let i = 0; i < days; i++) s += daily.get(toKey(addDays(end, -i))) ?? 0;
    return s;
  };
  const out: LoadPoint[] = [];
  for (let d = fromKey(from); toKey(d) <= to; d = addDays(d, 1)) {
    const acute = sumBack(d, 7);
    const chronic = sumBack(d, 28) / 4;
    out.push({
      date: toKey(d),
      day: Math.round(daily.get(toKey(d)) ?? 0),
      acute: Math.round(acute),
      chronic: Math.round(chronic),
      ratio: chronic >= 1 ? Math.round((acute / chronic) * 100) / 100 : null,
    });
  }
  return out;
}

export type LoadZone = 'low' | 'productive' | 'high' | 'spike';

export const LOAD_ZONES: Record<LoadZone, { label: string; ok: boolean; text: string }> = {
  low: {
    label: 'Easing off',
    ok: true,
    text: 'This week is lighter than your recent average. Fine for a recovery or taper week; several in a row lose fitness.',
  },
  productive: {
    label: 'Productive',
    ok: true,
    text: 'This week is in line with what your body is used to. This is where fitness builds with the least injury risk.',
  },
  high: {
    label: 'Pushing hard',
    ok: false,
    text: 'This week is clearly above your recent average. Keep the easy runs truly easy and sleep well.',
  },
  spike: {
    label: 'Load spike',
    ok: false,
    text: 'This week is far above your recent average, the pattern most linked to running injuries. Cut a session or shorten the long run.',
  },
};

/** Ratio bands commonly used for the acute:chronic workload ratio. */
export const loadZone = (ratio: number): LoadZone =>
  ratio < 0.8 ? 'low' : ratio <= 1.3 ? 'productive' : ratio <= 1.5 ? 'high' : 'spike';

// ───────────────────────────── Runs against the plan ─────────────────────────────

/** All runs on one day as a single log entry: total distance and moving time, time-weighted HR. */
export function combineRuns(runs: GActivity[]): RunLog {
  const km = Math.round(runs.reduce((s, a) => s + a.km, 0) * 100) / 100;
  const sec = runs.reduce((s, a) => s + a.sec, 0);
  const withHr = runs.filter((a) => a.hr && a.sec > 0);
  const hrSec = withHr.reduce((s, a) => s + a.sec, 0);
  const out: RunLog = { km, sec };
  if (hrSec > 0) out.hr = Math.round(withHr.reduce((s, a) => s + a.hr! * a.sec, 0) / hrSec);
  return out;
}

export interface RunDay {
  date: string;
  runs: GActivity[];
  /** the day's runs as one log entry */
  garmin: RunLog;
  /** the plan session for that day, when there is one you can log */
  session?: Session;
  /** what the plan says the day is when it is not loggable (rest day, before the plan) */
  planNote?: string;
  check?: CheckResult;
  logged?: RunLog;
  /** true when the log entry matches Garmin within rounding */
  logMatches: boolean;
}

const sameRun = (a: RunLog, b: RunLog) => Math.abs(a.km - b.km) < 0.005 && Math.abs(a.sec - b.sec) < 1;

/** Each day with at least one Garmin run since the plan started, newest first. */
export function runDays(activities: GActivity[], logs: LogBook): RunDay[] {
  const byDay = new Map<string, GActivity[]>();
  for (const a of activities) {
    if (!a.isRun || a.km < 0.2 || a.date < PLAN_START) continue;
    byDay.set(a.date, [...(byDay.get(a.date) ?? []), a]);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([date, runs]) => {
      runs.sort((a, b) => (a.time < b.time ? -1 : 1));
      const garmin = combineRuns(runs);
      const s = getSession(date);
      const logged = logs[date];
      const day: RunDay = { date, runs, garmin, logged, logMatches: !!logged && sameRun(logged, garmin) };
      if (isLoggable(s) && garmin.km > 0) {
        day.session = s;
        day.check = checkRun(s, garmin);
      } else {
        day.planNote = s?.type === 'rest' ? 'Rest day in the plan' : 'Not a plan session';
      }
      return day;
    });
}

/**
 * Log entries to write from Garmin, so runs never need logging by hand: every plan session with a
 * Garmin run gets Garmin's distance, time and heart rate. Feel and notes you added are kept, and
 * entries that already match are left alone (so applying the result twice changes nothing).
 */
export function autoFill(days: RunDay[]): Record<string, RunLog> {
  const out: Record<string, RunLog> = {};
  for (const d of days) {
    if (!d.session || !(d.garmin.km > 0 && d.garmin.sec > 0)) continue;
    // the log only stores heart rates in a plausible range
    const hr = d.garmin.hr !== undefined && d.garmin.hr >= 60 && d.garmin.hr <= 230 ? d.garmin.hr : undefined;
    const hrChanged = hr !== undefined && d.logged?.hr !== hr;
    if (d.logged && d.logMatches && !hrChanged) continue;
    const entry: RunLog = { ...d.logged, km: d.garmin.km, sec: d.garmin.sec };
    if (hr !== undefined) entry.hr = hr;
    out[d.date] = entry;
  }
  return out;
}

// ───────────────────────────── Readiness ─────────────────────────────

export interface Readiness {
  level: 'go' | 'easy' | 'back-off';
  headline: string;
  reasons: string[];
  /** the night/day the verdict is based on */
  date: string;
}

const HARD: Session['type'][] = ['speed', 'tempoLong', 'test', 'race'];

/**
 * A rule-based morning check from last night's HRV and sleep, resting HR against
 * the 28-day average, and how far Body Battery recharged.
 */
export function readiness(days: GDay[], todaySession?: Session): Readiness | null {
  const last = [...days].reverse().find((d) => d.sleep || d.hrv);
  if (!last) return null;
  const flags: string[] = [];

  const h = last.hrv;
  if (h?.lastNight && h.low && h.lastNight < h.low) {
    flags.push(`HRV ${h.lastNight} ms last night, under your usual range (${h.low}–${h.high} ms)`);
  } else if (h?.status === 'LOW' || h?.status === 'POOR') {
    flags.push('Garmin rates your HRV trend as low');
  }

  if (last.sleep?.score !== undefined && last.sleep.score < 60) {
    flags.push(`Sleep score ${last.sleep.score}: a poor night`);
  } else if (last.sleep && last.sleep.totalSec < 6 * 3600) {
    flags.push(`Only ${fmtHours(last.sleep.totalSec)} of sleep`);
  }

  const rhrs = days.filter((d) => d.restingHr && d.date !== last.date).map((d) => d.restingHr!);
  if (last.restingHr && rhrs.length >= 7) {
    const avg = rhrs.reduce((a, b) => a + b, 0) / rhrs.length;
    if (last.restingHr >= avg + 5) flags.push(`Resting HR ${last.restingHr}, ${Math.round(last.restingHr - avg)} above your average`);
  }

  if (last.bodyBatteryHigh !== undefined && last.bodyBatteryHigh < 50) {
    flags.push(`Body Battery only recharged to ${last.bodyBatteryHigh}`);
  }

  const hard = !!todaySession && HARD.includes(todaySession.type);
  if (flags.length === 0) {
    return {
      level: 'go',
      date: last.date,
      reasons: [],
      headline: hard ? 'Recovered. Good day for the hard session.' : 'Recovered. Run today as planned.',
    };
  }
  if (flags.length === 1) {
    return {
      level: 'easy',
      date: last.date,
      reasons: flags,
      headline: hard
        ? 'One warning sign. Start the session, and cut the last rep if it feels harder than it should.'
        : 'One warning sign. Run as planned, but keep it truly easy.',
    };
  }
  return {
    level: 'back-off',
    date: last.date,
    reasons: flags,
    headline: hard
      ? 'Several warning signs. Swap today’s hard session for an easy run and move it back a day.'
      : 'Several warning signs. Run short and easy, or rest today.',
  };
}

// ───────────────────────────── Formatting ─────────────────────────────

/** 7 h 05 */
export const fmtHours = (sec: number) => {
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};

/** "AEROBIC_BASE" → "Aerobic base" */
export const fmtEffect = (key?: string) =>
  key && key !== 'UNKNOWN' ? key.charAt(0) + key.slice(1).toLowerCase().replace(/_/g, ' ') : '';
