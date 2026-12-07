import { describe, expect, it } from 'vitest';
import { autoFill, combineRuns, loadSeries, loadZone, readiness, runDays, trimp } from './analysis';
import { dayKeys, isRunType, normalizeActivity, normalizeDays, normalizeVo2 } from './normalize';
import { getSession } from '../plan/plan';
import type { GActivity, GDay } from './types';

const act = (over: Partial<GActivity>): GActivity => ({
  id: Math.floor(Math.random() * 1e9),
  date: '2026-12-01',
  time: '06:00',
  name: 'Run',
  type: 'running',
  isRun: true,
  km: 5,
  sec: 1800,
  zoneSec: [0, 0, 0, 0, 0],
  ...over,
});

describe('normalize', () => {
  it('reads an activity and drops personal fields', () => {
    const a = normalizeActivity({
      activityId: 1,
      activityName: 'Jakarta Running',
      startTimeLocal: '2026-12-06 07:33:30',
      activityType: { typeKey: 'track_running' },
      distance: 10012.4,
      duration: 3950.2,
      movingDuration: 3914.6,
      averageHR: 158.4,
      ownerFullName: 'Someone',
      startLatitude: -6.18,
      hrTimeInZone_1: 57,
      hrTimeInZone_3: 1590.4,
      trainingEffectLabel: 'TEMPO',
    })!;
    expect(a).toMatchObject({ date: '2026-12-06', time: '07:33', km: 10.01, sec: 3915, hr: 158, isRun: true });
    expect(a.zoneSec).toEqual([57, 0, 1590, 0, 0]);
    expect(JSON.stringify(a)).not.toMatch(/Someone|-6\.18/);
  });

  it('rejects activities without an id or a start time', () => {
    expect(normalizeActivity({ startTimeLocal: '2026-12-06 07:00:00' })).toBeNull();
    expect(normalizeActivity({ activityId: 3 })).toBeNull();
  });

  it('knows running types', () => {
    expect(isRunType('running')).toBe(true);
    expect(isRunType('treadmill_running')).toBe(true);
    expect(isRunType('strength_training')).toBe(false);
  });

  it('lists every day in a range, across month ends', () => {
    expect(dayKeys('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
  });

  it('merges summaries, sleep and HRV into one row per day, with gaps kept', () => {
    const days = normalizeDays('2026-12-05', '2026-12-07', {
      summaries: { data: [{ calendarDate: '2026-12-07', heartRate: { restingValue: 49 }, bodyBattery: { maxValue: 96 } }] },
      sleep: [
        {
          calendarDate: '2026-12-07',
          sleepTimeSeconds: 33331,
          deepSleepSeconds: 3660,
          sleepScores: { overall: { value: 78, qualifierKey: 'FAIR' } },
        },
      ],
      hrv: { hrvSummaries: [{ calendarDate: '2026-12-06', lastNightAvg: 68, baseline: { balancedLow: 67, balancedUpper: 86 } }] },
    });
    expect(days.map((d) => d.date)).toEqual(['2026-12-05', '2026-12-06', '2026-12-07']);
    expect(days[0]).toEqual({ date: '2026-12-05' });
    expect(days[1].hrv).toMatchObject({ lastNight: 68, low: 67, high: 86 });
    expect(days[2]).toMatchObject({ restingHr: 49, bodyBatteryHigh: 96, sleep: { score: 78, deepSec: 3660, remSec: 0 } });
  });

  it('sorts VO2max oldest first and prefers the precise value', () => {
    expect(
      normalizeVo2([
        { generic: { calendarDate: '2026-12-06', vo2MaxPreciseValue: 50.94, vo2MaxValue: 51 } },
        { generic: { calendarDate: '2026-12-01', vo2MaxValue: 50 } },
        { generic: null },
      ]),
    ).toEqual([
      { date: '2026-12-01', value: 50 },
      { date: '2026-12-06', value: 50.9 },
    ]);
  });
});

describe('training load', () => {
  it('weights minutes by HR zone', () => {
    expect(trimp({ zoneSec: [600, 0, 1200, 0, 60] })).toBe(10 + 60 + 5);
  });

  it('compares the last 7 days with the 28-day weekly average', () => {
    // 100 load every Sunday for four weeks, then a 200 week
    const acts = ['2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29'].map((date) =>
      act({ date, zoneSec: [0, 3000, 0, 0, 0] }),
    );
    acts.push(act({ date: '2026-12-06', zoneSec: [0, 6000, 0, 0, 0] }));
    const s = loadSeries(acts, '2026-11-29', '2026-12-06');
    expect(s[0]).toMatchObject({ date: '2026-11-29', acute: 100, chronic: 100, ratio: 1 });
    expect(s.at(-1)).toMatchObject({ day: 200, acute: 200, chronic: 125, ratio: 1.6 });
    expect(loadZone(1.6)).toBe('spike');
    expect(loadZone(1)).toBe('productive');
    expect(loadZone(0.5)).toBe('low');
  });

  it('has no ratio before there is chronic load', () => {
    expect(loadSeries([], '2026-12-01', '2026-12-01')[0].ratio).toBeNull();
  });
});

describe('runs against the plan', () => {
  it('combines a run and its cool-down into one entry', () => {
    expect(
      combineRuns([act({ km: 10.01, sec: 3914, hr: 158 }), act({ km: 1.01, sec: 457, hr: 141 })]),
    ).toEqual({ km: 11.02, sec: 4371, hr: 156 });
  });

  it('matches days to plan sessions', () => {
    // find a loggable and a rest day in the first plan week
    const run = '2026-11-24';
    const rest = '2026-11-23';
    expect(getSession(run)?.type).not.toBe('rest');
    expect(getSession(rest)?.type).toBe('rest');
    const acts = [
      act({ date: run, km: 8 }),
      act({ date: rest, km: 3 }),
      act({ date: '2026-11-25', km: 6 }),
      act({ date: '2026-11-01', km: 10 }), // before the plan
      act({ date: '2026-11-26', type: 'strength_training', isRun: false }),
    ];
    const days = runDays(acts, { '2026-11-25': { km: 6, sec: 1800 } });
    expect(days.map((d) => d.date)).toEqual(['2026-11-25', run, rest]);
    expect(days[0].logMatches).toBe(true);
    expect(days[1].check).toBeDefined();
    expect(days[2].planNote).toBe('Rest day in the plan');
    // the matching day is already in the log; only the unlogged plan day needs filling
    expect(Object.keys(autoFill(days))).toEqual([run]);
  });

  it('fills the log from Garmin, keeping feel and notes, and is stable once applied', () => {
    const acts = [
      act({ date: '2026-11-24', km: 8.04, sec: 2900, hr: 148 }),
      act({ date: '2026-11-25', km: 6.5, sec: 2500, hr: 150 }),
      act({ date: '2026-11-26', km: 5, sec: 1700, hr: 40 }), // implausible HR: not stored
    ];
    // a hand-typed "as planned" entry with a note, and a different manual entry
    const logs = {
      '2026-11-24': { km: 8, sec: 3000, feel: 'ok' as const, notes: 'humid' },
      '2026-11-26': { km: 5, sec: 1700 },
    };
    const fill = autoFill(runDays(acts, logs));
    expect(fill).toEqual({
      '2026-11-24': { km: 8.04, sec: 2900, hr: 148, feel: 'ok', notes: 'humid' },
      '2026-11-25': { km: 6.5, sec: 2500, hr: 150 },
    });
    // applying it once means nothing is left to fill
    expect(autoFill(runDays(acts, { ...logs, ...fill }))).toEqual({});
  });
});

describe('readiness', () => {
  const base = (over: Partial<GDay> = {}): GDay[] => [
    ...Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(20 + i).padStart(2, '0')}`, restingHr: 48 })),
    {
      date: '2026-12-07',
      restingHr: 49,
      bodyBatteryHigh: 90,
      sleep: { score: 80, totalSec: 8 * 3600, deepSec: 0, lightSec: 0, remSec: 0, awakeSec: 0 },
      hrv: { lastNight: 72, low: 67, high: 86, status: 'BALANCED' },
      ...over,
    },
  ];

  it('gives a green light when everything is normal', () => {
    expect(readiness(base())?.level).toBe('go');
  });

  it('counts warning signs', () => {
    expect(readiness(base({ restingHr: 56 }))?.level).toBe('easy');
    const r = readiness(base({ restingHr: 56, hrv: { lastNight: 55, low: 67, high: 86 }, bodyBatteryHigh: 40 }))!;
    expect(r.level).toBe('back-off');
    expect(r.reasons).toHaveLength(3);
  });

  it('returns nothing without sleep or HRV data', () => {
    expect(readiness([{ date: '2026-12-07', restingHr: 50 }])).toBeNull();
  });
});
