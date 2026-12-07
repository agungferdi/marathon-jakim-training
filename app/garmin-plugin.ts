// Local Garmin endpoint for the dev and preview servers.
//
// GET /api/garmin            → GarminSnapshot (cached for 10 minutes)
// GET /api/garmin?refresh=1  → fetch fresh data from Garmin now
//
// Every fresh fetch from Garmin also upserts the activities into Supabase
// (garmin_activities) when VITE_SUPABASE_URL and SUPABASE_SECRET_KEY are set.
//
// The Personal API key stays on this machine: it is read from app/.env.local
// (GARMIN_PERSONAL_API_KEY, no VITE_ prefix, so it never reaches the browser bundle),
// exchanged for a 24-hour bearer token, and used server-side only.
// Garmin docs: https://developer.garmin.com/gc-developer-program/personal/personal-api
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv, type Connect, type Plugin } from 'vite';
import {
  activityRow,
  normalizeActivities,
  normalizeDays,
  normalizeFitnessAge,
  normalizeVo2,
  normalizeZones,
  type ActivityRow,
} from './src/garmin/normalize.ts';
import type { GarminSnapshot } from './src/garmin/types.ts';
import { getSession } from './src/plan/plan.ts';
import { saveActivities, type SupabaseConfig } from './supabase-sync.ts';

/** The plan session's title on a day, for the Supabase row. */
const planTitle = (date: string) => {
  const s = getSession(date);
  return s && s.type !== 'rest' && s.type !== 'past' ? s.title : null;
};

const BASE = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const KEY_PAGE = 'https://connect.garmin.com/app/settings/personalApiToken';
const CACHE_MS = 10 * 60 * 1000;

/** How far back each part of the dashboard looks. */
export const WINDOWS = { activityDays: 119, recoveryDays: 28, vo2Days: 182 };

class GarminError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const localKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (today: Date, n: number) =>
  localKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));

export function garminPlugin(): Plugin {
  let apiKey = '';
  let supabase: SupabaseConfig | null = null;
  let token: { value: string; exp: number } | null = null;
  let cache: { at: number; data: GarminSnapshot } | null = null;
  let inFlight: Promise<GarminSnapshot> | null = null;

  async function bearer(force = false): Promise<string> {
    if (!force && token && token.exp - Date.now() > 60 * 60 * 1000) return token.value;
    const r = await fetch(BASE + TOKEN_PATH, {
      method: 'POST',
      headers: { Accept: '*/*', Authorization: `ApiKey ${apiKey}` },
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
    const today = localKey(now);
    const recFrom = daysAgo(now, WINDOWS.recoveryDays - 1);
    const missing: string[] = [];

    // The token must exist before the parallel calls, or each would exchange the key itself.
    await bearer();

    const settle = async <T,>(name: string, p: Promise<T>): Promise<T | undefined> => {
      try {
        return await p;
      } catch (e) {
        if (e instanceof GarminError && e.status === 401) throw e;
        missing.push(name);
        return undefined;
      }
    };

    const [acts, summaries, sleep, hrv, vo2, zones, fitnessAge] = await Promise.all([
      settle('activities', activities(daysAgo(now, WINDOWS.activityDays), today)),
      settle('daily summaries', get(`/usersummary-service/v2/dailysummaries?startDate=${recFrom}&endDate=${today}`)),
      settle('sleep', get(`/sleep-service/sleep/dailySleepSummariesByDate?startDate=${recFrom}&endDate=${today}`)),
      settle('HRV', get(`/hrv-service/hrv/daily/${recFrom}/${today}`)),
      settle('VO2max', get(`/metrics-service/metrics/maxmet/daily/${daysAgo(now, WINDOWS.vo2Days)}/${today}`)),
      settle('heart-rate zones', get('/biometric-service/heartRateZones/v2')),
      settle('fitness age', get(`/fitnessage-service/fitnessage/v2/${today}`)),
    ]);

    if (missing.length === 7) throw new GarminError('Could not reach Garmin. Check your connection and try again.', 502);

    let saved: GarminSnapshot['supabase'];
    if (supabase && acts) {
      const rows = acts.map((a) => activityRow(a, planTitle)).filter((r): r is ActivityRow => !!r);
      saved = await saveActivities(supabase, rows);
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

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
  };

  const handler: Connect.NextHandleFunction = (req: IncomingMessage, res: ServerResponse, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/garmin') return next();
    if (!apiKey) {
      send(res, 503, {
        error: 'no-key',
        message: `Add GARMIN_PERSONAL_API_KEY to app/.env.local (create a key at ${KEY_PAGE}), then restart the dev server.`,
      });
      return;
    }
    snapshot(url.searchParams.has('refresh')).then(
      (data) => send(res, 200, data),
      (e: unknown) => {
        const status = e instanceof GarminError ? e.status : 502;
        const message = e instanceof Error ? e.message : 'Unknown error talking to Garmin.';
        send(res, status === 401 ? 401 : 502, { error: status === 401 ? 'bad-key' : 'garmin', message });
      },
    );
  };

  return {
    name: 'garmin-personal-api',
    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || config.root, '');
      apiKey = (env.GARMIN_PERSONAL_API_KEY ?? '').trim();
      const url = (env.VITE_SUPABASE_URL ?? '').trim();
      const secretKey = (env.SUPABASE_SECRET_KEY ?? '').trim();
      supabase = url && secretKey ? { url, secretKey } : null;
    },
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
