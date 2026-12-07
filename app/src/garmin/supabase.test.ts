import { afterEach, describe, expect, it, vi } from 'vitest';
import { activityRow } from './normalize';
import { saveActivities } from '../../server/supabase';

const RAW = {
  activityId: 25305099745,
  activityName: 'Jakarta Running',
  startTimeLocal: '2026-12-06 06:07:19',
  activityType: { typeKey: 'running' },
  distance: 10012,
  movingDuration: 3914.4,
  elapsedDuration: 4001.2,
  averageHR: 158,
  maxHR: 178,
  elevationGain: 12.34,
  calories: 640.6,
  avgPower: 250,
  vO2MaxValue: 51,
  trainingEffectLabel: 'TEMPO',
  aerobicTrainingEffect: 3.9,
  hrTimeInZone_2: 246,
  ownerFullName: 'Someone',
  ownerId: 1,
  startLatitude: -6.18,
  endLongitude: 106.8,
  locationName: 'Jakarta',
};

describe('activityRow', () => {
  it('builds a Supabase row and strips identifying fields from raw', () => {
    const row = activityRow(RAW, (d) => (d === '2026-12-06' ? 'Long run' : null))!;
    expect(row).toMatchObject({
      id: 25305099745,
      activity_date: '2026-12-06',
      start_time: '06:07:19',
      is_run: true,
      distance_km: 10.01,
      moving_sec: 3914,
      elapsed_sec: 4001,
      avg_pace_sec_km: 391,
      elevation_gain_m: 12.3,
      calories: 641,
      vo2max: 51,
      hr_zone_sec: [0, 246, 0, 0, 0],
      plan_session: 'Long run',
    });
    const raw = JSON.stringify(row.raw);
    expect(raw).not.toMatch(/Someone|ownerId|-6\.18|106\.8|locationName/);
    expect(row.raw.averageHR).toBe(158);
  });

  it('has no pace for non-runs', () => {
    const row = activityRow({ ...RAW, activityType: { typeKey: 'strength_training' }, distance: 0 })!;
    expect(row.is_run).toBe(false);
    expect(row.avg_pace_sec_km).toBeNull();
  });
});

describe('saveActivities', () => {
  afterEach(() => vi.unstubAllGlobals());
  const cfg = { url: 'https://x.supabase.co', secretKey: 'sb_secret_test' };
  const rows = [activityRow(RAW)!, activityRow({ ...RAW, activityId: 2 })!];

  it('upserts on id and counts new rows', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (!init?.method) return new Response(JSON.stringify([{ id: 2 }]), { status: 200 });
      return new Response(null, { status: 201 });
    });
    const res = await saveActivities(cfg, rows);
    expect(res).toMatchObject({ ok: true, saved: 2, added: 1 });
    expect(calls[0].url).toContain('select=id&id=in.(25305099745,2)');
    expect(calls[1].url).toContain('on_conflict=id');
    expect((calls[1].init!.headers as Record<string, string>).Prefer).toContain('merge-duplicates');
  });

  it('explains a missing table', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ code: 'PGRST205', message: 'not found' }), { status: 404 }),
    );
    const res = await saveActivities(cfg, rows);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.message).toMatch(/garmin_activities\.sql/);
  });
});
