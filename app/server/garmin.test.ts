import { describe, expect, it } from 'vitest';
import { configFromEnv, createGarminService, todayIn } from './garmin';

const url = new URL('http://x/api/garmin');

describe('passcode gate', () => {
  it('refuses to serve on a hosted deployment without a passcode', async () => {
    const svc = createGarminService(configFromEnv({ GARMIN_PERSONAL_API_KEY: 'k' }, true));
    const res = await svc.handle(url, null);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: 'no-passcode' });
  });

  it('asks for the passcode, and rejects a wrong one', async () => {
    const svc = createGarminService(configFromEnv({ GARMIN_PERSONAL_API_KEY: 'k', GARMIN_PASSCODE: 'run-sub-350' }, true));
    expect(await svc.handle(url, null)).toMatchObject({ status: 401, body: { error: 'passcode' } });
    expect(await svc.handle(url, 'nope')).toMatchObject({ status: 401, body: { error: 'passcode', wrong: true } });
  });

  it('lets the right passcode through to the Garmin check', async () => {
    const svc = createGarminService(configFromEnv({ GARMIN_PASSCODE: 'run-sub-350' }, true));
    // no Garmin key configured, so it stops at the next gate: proves the passcode passed
    expect(await svc.handle(url, 'run-sub-350')).toMatchObject({ status: 503, body: { error: 'no-key' } });
  });

  it('needs no passcode locally unless one is set', async () => {
    const svc = createGarminService(configFromEnv({}, false));
    expect(await svc.handle(url, null)).toMatchObject({ status: 503, body: { error: 'no-key' } });
  });
});

describe('config', () => {
  it('accepts either Supabase URL name and defaults to Jakarta time', () => {
    const c = configFromEnv({ VITE_SUPABASE_URL: 'https://a.supabase.co', SUPABASE_SECRET_KEY: 's' }, true);
    expect(c.supabase).toEqual({ url: 'https://a.supabase.co', secretKey: 's' });
    expect(c.timeZone).toBe('Asia/Jakarta');
    expect(configFromEnv({ SUPABASE_URL: 'u' }, true).supabase).toBeNull();
  });

  it('works out today in Jakarta while UTC is still on the previous day', () => {
    // 22:30 UTC on 6 Dec = 05:30 on 7 Dec in Jakarta (UTC+7)
    expect(todayIn('Asia/Jakarta', new Date('2026-12-06T22:30:00Z'))).toBe('2026-12-07');
  });
});
