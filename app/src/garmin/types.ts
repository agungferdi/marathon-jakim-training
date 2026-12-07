// The compact, trimmed snapshot the local Garmin endpoint (/api/garmin) returns.
// Built on the dev server from Garmin Connect Personal API responses (see normalize.ts).
// It deliberately leaves out names, profile pictures and GPS coordinates.

export interface GActivity {
  id: number;
  /** local calendar day, YYYY-MM-DD */
  date: string;
  /** local start time, HH:MM */
  time: string;
  name: string;
  /** Garmin type key: running, track_running, strength_training, … */
  type: string;
  isRun: boolean;
  km: number;
  /** moving time, seconds */
  sec: number;
  hr?: number;
  maxHr?: number;
  cadence?: number;
  /** Garmin's training-effect label: AEROBIC_BASE, TEMPO, VO2MAX, … */
  effect?: string;
  aerobicTE?: number;
  anaerobicTE?: number;
  /** seconds spent in HR zones 1–5 */
  zoneSec: [number, number, number, number, number];
}

export interface GDay {
  date: string;
  restingHr?: number;
  steps?: number;
  stressAvg?: number;
  bodyBatteryHigh?: number;
  bodyBatteryLow?: number;
  bodyBatteryLatest?: number;
  sleep?: {
    score?: number;
    /** EXCELLENT, GOOD, FAIR, POOR */
    quality?: string;
    totalSec: number;
    deepSec: number;
    lightSec: number;
    remSec: number;
    awakeSec: number;
  };
  hrv?: {
    lastNight?: number;
    weeklyAvg?: number;
    /** Garmin's "balanced" baseline band */
    low?: number;
    high?: number;
    /** BALANCED, UNBALANCED, LOW, POOR */
    status?: string;
  };
}

export interface GVo2 {
  date: string;
  value: number;
}

export interface GarminSnapshot {
  fetchedAt: string;
  /** the day the server treated as today */
  today: string;
  /** all activities in the activity window, newest first */
  activities: GActivity[];
  /** recovery window, oldest first, one entry per day */
  days: GDay[];
  /** running VO2max estimates, oldest first */
  vo2: GVo2[];
  hrZones?: { floors: [number, number, number, number, number]; maxHr?: number; restingHr?: number };
  fitnessAge?: { age: number; fitnessAge: number };
  /** datasets that could not be loaded this time */
  missing: string[];
  /** result of saving activities to Supabase on this fetch; absent when Supabase isn't configured */
  supabase?: SupabaseResult;
}

export type SupabaseResult =
  | { ok: true; saved: number; added: number; at: string }
  | { ok: false; message: string; at: string };

export type GarminState =
  | { status: 'loading' }
  | { status: 'off'; message: string }
  | { status: 'locked'; /** the last passcode was wrong */ wrong: boolean }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: GarminSnapshot; refreshing: boolean; /** why the last refresh failed */ error?: string };
