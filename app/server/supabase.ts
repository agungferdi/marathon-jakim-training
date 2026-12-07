// Saves Garmin activities to Supabase (table: garmin_activities, see ../../supabase/garmin_activities.sql).
// Server-only: uses the secret key, which must never reach the browser bundle.
import type { ActivityRow } from '../src/garmin/normalize.js';
import type { SupabaseResult } from '../src/garmin/types.js';

const TABLE = 'garmin_activities';
const CHUNK = 200;

export interface SupabaseConfig {
  url: string;
  secretKey: string;
}

/** Upsert rows by Garmin activity id. Returns how many were saved and how many were new. */
export async function saveActivities(cfg: SupabaseConfig, rows: ActivityRow[]): Promise<SupabaseResult> {
  const at = new Date().toISOString();
  if (!rows.length) return { ok: true, saved: 0, added: 0, at };
  const base = `${cfg.url.replace(/\/$/, '')}/rest/v1/${TABLE}`;
  const headers = {
    apikey: cfg.secretKey,
    Authorization: `Bearer ${cfg.secretKey}`,
    'Content-Type': 'application/json',
  };

  try {
    // Which ids are already stored, so the button can say how many runs are new.
    const known = new Set<number>();
    for (let i = 0; i < rows.length; i += CHUNK) {
      const ids = rows.slice(i, i + CHUNK).map((r) => r.id);
      const r = await fetch(`${base}?select=id&id=in.(${ids.join(',')})`, { headers });
      if (!r.ok) return failure(r.status, await r.text(), at);
      for (const row of (await r.json()) as { id: number }[]) known.add(Number(row.id));
    }

    for (let i = 0; i < rows.length; i += CHUNK) {
      const batch = rows.slice(i, i + CHUNK).map((row) => ({ ...row, synced_at: at }));
      const r = await fetch(`${base}?on_conflict=id`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(batch),
      });
      if (!r.ok) return failure(r.status, await r.text(), at);
    }
    return { ok: true, saved: rows.length, added: rows.filter((r) => !known.has(r.id)).length, at };
  } catch (e) {
    return { ok: false, at, message: `Could not reach Supabase: ${e instanceof Error ? e.message : String(e)}` };
  }
}

function failure(status: number, body: string, at: string): SupabaseResult {
  let code = '';
  let msg = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as { code?: string; message?: string };
    code = j.code ?? '';
    msg = j.message ?? msg;
  } catch {
    /* not JSON */
  }
  if (code === 'PGRST205' || code === '42P01' || status === 404) {
    return {
      ok: false,
      at,
      message: 'The garmin_activities table doesn’t exist yet. Run supabase/garmin_activities.sql in the Supabase SQL editor.',
    };
  }
  if (status === 401 || status === 403) {
    return { ok: false, at, message: 'Supabase rejected the secret key. Check SUPABASE_SECRET_KEY in app/.env.local.' };
  }
  return { ok: false, at, message: `Supabase error (HTTP ${status}): ${msg}` };
}
