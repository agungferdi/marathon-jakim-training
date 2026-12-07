// Turns raw Garmin Connect Personal API responses into a GarminSnapshot.
// Runs on the dev server (garmin-plugin.ts). Pure functions, so it is easy to test.
import type { GActivity, GDay, GVo2 } from './types.js';

type Raw = Record<string, unknown>;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const round = (v: number | undefined, dp = 0) => (v === undefined ? undefined : Math.round(v * 10 ** dp) / 10 ** dp);

/** Running activity types (running, track_running, treadmill_running, trail_running, …). */
export const isRunType = (type: string) => type === 'running' || type.endsWith('_running');

export function normalizeActivity(raw: unknown): GActivity | null {
  const a = obj(raw);
  const id = num(a.activityId);
  const start = str(a.startTimeLocal);
  if (!id || !start || !/^\d{4}-\d{2}-\d{2}/.test(start)) return null;
  const type = str(obj(a.activityType).typeKey) ?? 'other';
  const zone = (i: number) => Math.round(num(a[`hrTimeInZone_${i}`]) ?? 0);
  return {
    id,
    date: start.slice(0, 10),
    time: start.slice(11, 16),
    name: str(a.activityName) ?? '',
    type,
    isRun: isRunType(type),
    km: round((num(a.distance) ?? 0) / 1000, 2)!,
    sec: Math.round(num(a.movingDuration) ?? num(a.duration) ?? 0),
    hr: round(num(a.averageHR)),
    maxHr: round(num(a.maxHR)),
    cadence: round(num(a.averageRunningCadenceInStepsPerMinute)),
    effect: str(a.trainingEffectLabel),
    aerobicTE: round(num(a.aerobicTrainingEffect), 1),
    anaerobicTE: round(num(a.anaerobicTrainingEffect), 1),
    zoneSec: [zone(1), zone(2), zone(3), zone(4), zone(5)],
  };
}

/** Garmin summary fields that identify you or where you were. Never stored. */
const PRIVATE_FIELDS = /^(owner|startLatitude|startLongitude|endLatitude|endLongitude|locationName$)/;

export interface ActivityRow {
  id: number;
  activity_date: string;
  start_time: string;
  name: string | null;
  type: string;
  is_run: boolean;
  distance_km: number;
  moving_sec: number;
  elapsed_sec: number | null;
  avg_pace_sec_km: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  avg_cadence: number | null;
  elevation_gain_m: number | null;
  calories: number | null;
  avg_power_w: number | null;
  training_effect: string | null;
  aerobic_te: number | null;
  anaerobic_te: number | null;
  vo2max: number | null;
  hr_zone_sec: number[];
  plan_session: string | null;
  raw: Record<string, unknown>;
}

/** One row for the Supabase garmin_activities table (see supabase/garmin_activities.sql). */
export function activityRow(raw: unknown, planSession?: (date: string) => string | null): ActivityRow | null {
  const a = normalizeActivity(raw);
  if (!a) return null;
  const r = obj(raw);
  const clean = Object.fromEntries(Object.entries(r).filter(([k]) => !PRIVATE_FIELDS.test(k)));
  const n = (v: unknown, dp = 0) => round(num(v), dp) ?? null;
  const startSec = (str(r.startTimeLocal) ?? '').slice(11, 19);
  return {
    id: a.id,
    activity_date: a.date,
    start_time: /^\d{2}:\d{2}:\d{2}$/.test(startSec) ? startSec : `${a.time}:00`,
    name: a.name || null,
    type: a.type,
    is_run: a.isRun,
    distance_km: a.km,
    moving_sec: a.sec,
    elapsed_sec: n(r.elapsedDuration),
    avg_pace_sec_km: a.isRun && a.km > 0 ? Math.round(a.sec / a.km) : null,
    avg_hr: a.hr ?? null,
    max_hr: a.maxHr ?? null,
    avg_cadence: a.cadence ?? null,
    elevation_gain_m: n(r.elevationGain, 1),
    calories: n(r.calories),
    avg_power_w: n(r.avgPower),
    training_effect: a.effect ?? null,
    aerobic_te: a.aerobicTE ?? null,
    anaerobic_te: a.anaerobicTE ?? null,
    vo2max: n(r.vO2MaxValue, 1),
    hr_zone_sec: a.zoneSec,
    plan_session: planSession?.(a.date) ?? null,
    raw: clean,
  };
}

export function normalizeActivities(raw: unknown[]): GActivity[] {
  const seen = new Set<number>();
  const out: GActivity[] = [];
  for (const r of raw) {
    const a = normalizeActivity(r);
    if (!a || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push(a);
  }
  return out.sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1));
}

/** Every calendar day from `from` to `to`, inclusive. Keys are YYYY-MM-DD; works in UTC so no DST surprises. */
export function dayKeys(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const byDate = (list: unknown[], field = 'calendarDate') => {
  const m = new Map<string, Raw>();
  for (const r of list) {
    const o = obj(r);
    const k = str(o[field]);
    if (k) m.set(k, o);
  }
  return m;
};

const asList = (v: unknown, key?: string): unknown[] => {
  if (Array.isArray(v)) return v;
  if (key && Array.isArray(obj(v)[key])) return obj(v)[key] as unknown[];
  return [];
};

/** Merge daily summaries, sleep summaries and HRV summaries into one row per day. */
export function normalizeDays(
  from: string,
  to: string,
  raw: { summaries?: unknown; sleep?: unknown; hrv?: unknown },
): GDay[] {
  const sums = byDate(asList(raw.summaries, 'data'));
  const sleeps = byDate(asList(raw.sleep));
  const hrvs = byDate(asList(raw.hrv, 'hrvSummaries'));

  return dayKeys(from, to).map((date) => {
    const day: GDay = { date };
    const s = sums.get(date);
    if (s) {
      day.restingHr = num(obj(s.heartRate).restingValue);
      day.steps = num(obj(obj(s.movement).steps).value);
      day.stressAvg = num(obj(s.stress).avgLevel);
      const bb = obj(s.bodyBattery);
      day.bodyBatteryHigh = num(bb.maxValue);
      day.bodyBatteryLow = num(bb.minValue);
      day.bodyBatteryLatest = num(bb.latestValue);
    }
    const sl = sleeps.get(date);
    const total = num(sl?.sleepTimeSeconds);
    if (sl && total) {
      const overall = obj(obj(sl.sleepScores).overall);
      day.sleep = {
        score: num(overall.value),
        quality: str(overall.qualifierKey),
        totalSec: total,
        deepSec: num(sl.deepSleepSeconds) ?? 0,
        lightSec: num(sl.lightSleepSeconds) ?? 0,
        remSec: num(sl.remSleepSeconds) ?? 0,
        awakeSec: num(sl.awakeSleepSeconds) ?? 0,
      };
    }
    const h = hrvs.get(date);
    if (h) {
      const base = obj(h.baseline);
      day.hrv = {
        lastNight: num(h.lastNightAvg),
        weeklyAvg: num(h.weeklyAvg),
        low: num(base.balancedLow),
        high: num(base.balancedUpper),
        status: str(h.status),
      };
    }
    return day;
  });
}

export function normalizeVo2(raw: unknown): GVo2[] {
  const out: GVo2[] = [];
  for (const r of asList(raw)) {
    const g = obj(obj(r).generic);
    const date = str(g.calendarDate);
    const value = num(g.vo2MaxPreciseValue) ?? num(g.vo2MaxValue);
    if (date && value) out.push({ date, value: Math.round(value * 10) / 10 });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function normalizeZones(raw: unknown) {
  const list = asList(raw);
  const z = obj(list.find((r) => obj(r).sport === 'RUNNING') ?? list.find((r) => obj(r).sport === 'DEFAULT') ?? list[0]);
  const floors = [1, 2, 3, 4, 5].map((i) => num(z[`zone${i}Floor`]));
  if (floors.some((f) => f === undefined)) return undefined;
  return {
    floors: floors as [number, number, number, number, number],
    maxHr: num(z.maxHeartRateUsed),
    restingHr: num(z.restingHeartRateUsed),
  };
}

export function normalizeFitnessAge(raw: unknown) {
  const f = obj(raw);
  const age = num(f.chronologicalAge);
  const fitnessAge = num(f.fitnessAge);
  return age && fitnessAge ? { age, fitnessAge: Math.round(fitnessAge) } : undefined;
}
