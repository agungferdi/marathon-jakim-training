// The /api/garmin endpoint, shared by the local Vite server (garmin-plugin.ts) and Vercel (api/garmin.ts).
//
// GET /api/garmin            → GarminSnapshot (cached for 10 minutes)
// GET /api/garmin?refresh=1  → fetch fresh data from Garmin now
//
// Every fresh fetch also upserts the activities into Supabase (garmin_activities).
// Keys come from server-side environment variables only and never reach the browser.
// When a passcode is configured, requests must send it in the x-garmin-passcode header.
// Garmin docs: https://developer.garmin.com/gc-developer-program/personal/personal-api
//
// Relative imports carry .js extensions so the compiled files run as plain Node ESM on Vercel.
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  activityRow,
  normalizeActivities,
  normalizeDays,
  normalizeFitnessAge,
  normalizeVo2,
  normalizeZones,
  type ActivityRow,
} from '../src/garmin/normalize.js';
import type { GarminSnapshot } from '../src/garmin/types.js';
import { getSession } from '../src/plan/plan.js';
import { saveActivities, type SupabaseConfig } from './supabase.js';

const BASE = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const KEY_PAGE = 'https://connect.garmin.com/app/settings/personalApiToken';
const CACHE_MS = 10 * 60 * 1000;
export const PASSCODE_HEADER = 'x-garmin-passcode';

/** How far back each part of the dashboard looks. */
export const WINDOWS = { activityDays: 119, recoveryDays: 28, vo2Days: 182 };

export interface GarminConfig {
  garminKey: string;
  supabase: SupabaseConfig | null;
  /** empty = no passcode */
  passcode: string;
  /** refuse to serve without a passcode (hosted deployments) */
  requirePasscode: boolean;
  /** the runner's time zone: decides what "today" is, even on a UTC server */
  timeZone: string;
}

type Env = Record<string, string | undefined>;

export function configFromEnv(env: Env, hosted: boolean): GarminConfig {
  const url = (env.SUPABASE_URL ?? env.VITE_SUPABASE_URL ?? '').trim();
  const secretKey = (env.SUPABASE_SECRET_KEY ?? '').trim();
  return {
    garminKey: (env.GARMIN_PERSONAL_API_KEY ?? '').trim(),
    supabase: url && secretKey ? { url, secretKey } : null,
    passcode: (env.GARMIN_PASSCODE ?? '').trim(),
    requirePasscode: hosted,
    timeZone: (env.GARMIN_TIMEZONE ?? '').trim() || 'Asia/Jakarta',
  };
}

class GarminError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Today's date key in a time zone, e.g. 2026-12-07 in Jakarta while UTC is still on the 6th. */
export const todayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

const minusDays = (key: string, n: number) => {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

/** The plan session's title on a day, for the Supabase row. */
const planTitle = (date: string) => {
  const s = getSession(date);
  return s && s.type !== 'rest' && s.type !== 'past' ? s.title : null;
};

const sha = (s: string) => createHash('sha256').update(s).digest();
const sameSecret = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

export interface ApiResponse {
  status: number;
  body: unknown;
}

/** Holds the bearer token and the 10-minute snapshot cache between requests. */
export function createGarminService(cfg: GarminConfig) {
  let token: { value: string; exp: number } | null = null;
  let cache: { at: number; data: GarminSnapshot } | null = null;
  let inFlight: Promise<GarminSnapshot> | null = null;

  async function bearer(force = false): Promise<string> {
    if (!force && token && token.exp - Date.now() > 60 * 60 * 1000) return token.value;
    const r = await fetch(BASE + TOKEN_PATH, {
      method: 'POST',
      headers: { Accept: '*/*', Authorization: `ApiKey ${cfg.garminKey}` },
    });
    if (r.status === 401 || r.status === 403) {
      throw new GarminError(`Garmin rejected the API key. It may have expired or been revoked. Create a new one at ${KEY_PAGE}`, 401);
    }
    if (!r.ok) throw new GarminError(`Garmin token exchange failed (HTTP ${r.status}).`, 502);
    const value = (await r.text()).trim();
    let exp = Date.now() + 23 * 60 * 60 * 1000;
    try {
      const payload = JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8'));
      if (typeof payload.exp === 'number') exp = payload.exp * 1000;
    } catch {
      /* not a JWT we can read: fall back to 23 hours */
    }
    token = { value, exp };
    return value;
  }

  async function get(path: string): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await fetch(BASE + path, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${await bearer(attempt > 0)}` },
      });
      if (r.status === 401 && attempt === 0) continue; // token revoked early: exchange once more
      if (!r.ok) throw new GarminError(`HTTP ${r.status} from ${path.split('?')[0]}`, r.status);
      const text = await r.text();
      return text ? JSON.parse(text) : null;
    }
    throw new GarminError('Garmin keeps rejecting the access token.', 401);
  }

  async function activities(from: string, to: string): Promise<unknown[]> {
    const all: unknown[] = [];
    for (let start = 0; start < 1000; start += 100) {
      const page = await get(
        `/activitylist-service/activities/search/activities?start=${start}&limit=100&startDate=${from}&endDate=${to}`,
      );
      if (!Array.isArray(page)) break;
      all.push(...page);
      if (page.length < 100) break;
    }
    return all;
  }

  async function build(): Promise<GarminSnapshot> {
    const now = new Date();
    const today = todayIn(cfg.timeZone, now);
    const recFrom = minusDays(today, WINDOWS.recoveryDays - 1);
    const missing: string[] = [];

    // The token must exist before the parallel calls, or each would exchange the key itself.
    await bearer();

    const settle = async <T>(name: string, p: Promise<T>): Promise<T | undefined> => {
      try {
        return await p;
      } catch (e) {
        if (e instanceof GarminError && e.status === 401) throw e;
        missing.push(name);
        return undefined;
      }
    };

    const [acts, summaries, sleep, hrv, vo2, zones, fitnessAge] = await Promise.all([
      settle('activities', activities(minusDays(today, WINDOWS.activityDays), today)),
      settle('daily summaries', get(`/usersummary-service/v2/dailysummaries?startDate=${recFrom}&endDate=${today}`)),
      settle('sleep', get(`/sleep-service/sleep/dailySleepSummariesByDate?startDate=${recFrom}&endDate=${today}`)),
      settle('HRV', get(`/hrv-service/hrv/daily/${recFrom}/${today}`)),
      settle('VO2max', get(`/metrics-service/metrics/maxmet/daily/${minusDays(today, WINDOWS.vo2Days)}/${today}`)),
      settle('heart-rate zones', get('/biometric-service/heartRateZones/v2')),
      settle('fitness age', get(`/fitnessage-service/fitnessage/v2/${today}`)),
    ]);

    if (missing.length === 7) throw new GarminError('Could not reach Garmin. Check your connection and try again.', 502);

    let saved: GarminSnapshot['supabase'];
    if (cfg.supabase && acts) {
      const rows = acts.map((a) => activityRow(a, planTitle)).filter((r): r is ActivityRow => !!r);
      saved = await saveActivities(cfg.supabase, rows);
    }

    return {
      supabase: saved,
      fetchedAt: now.toISOString(),
      today,
      activities: normalizeActivities(acts ?? []),
      days: normalizeDays(recFrom, today, { summaries, sleep, hrv }),
      vo2: normalizeVo2(vo2),
      hrZones: normalizeZones(zones),
      fitnessAge: normalizeFitnessAge(fitnessAge),
      missing,
    };
  }

  function snapshot(refresh: boolean): Promise<GarminSnapshot> {
    if (!refresh && cache && Date.now() - cache.at < CACHE_MS) return Promise.resolve(cache.data);
    inFlight ??= build()
      .then((data) => {
        cache = { at: Date.now(), data };
        return data;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  /** Answer one GET /api/garmin request. */
  async function handle(url: URL, passcodeHeader: string | null): Promise<ApiResponse> {
    if (cfg.requirePasscode && !cfg.passcode) {
      return {
        status: 503,
        body: {
          error: 'no-passcode',
          message: 'Set GARMIN_PASSCODE in the Vercel project’s environment variables, then redeploy.',
        },
      };
    }
    if (cfg.passcode) {
      if (!passcodeHeader) return { status: 401, body: { error: 'passcode', message: 'Enter your passcode.' } };
      if (!sameSecret(passcodeHeader, cfg.passcode)) {
        await new Promise((r) => setTimeout(r, 1000)); // slow down guessing
        return { status: 401, body: { error: 'passcode', message: 'That passcode isn’t right.', wrong: true } };
      }
    }
    if (!cfg.garminKey) {
      return {
        status: 503,
        body: {
          error: 'no-key',
          message: `Add GARMIN_PERSONAL_API_KEY to the server’s environment (create a key at ${KEY_PAGE}).`,
        },
      };
    }
    try {
      return { status: 200, body: await snapshot(url.searchParams.has('refresh')) };
    } catch (e) {
      const status = e instanceof GarminError ? e.status : 502;
      const message = e instanceof Error ? e.message : 'Unknown error talking to Garmin.';
      return { status: status === 401 ? 401 : 502, body: { error: status === 401 ? 'bad-key' : 'garmin', message } };
    }
  }

  return { handle };
}
