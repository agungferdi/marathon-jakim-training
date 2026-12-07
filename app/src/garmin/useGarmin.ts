import { useCallback, useEffect, useRef, useState } from 'react';
import type { GarminSnapshot, GarminState } from './types';

const OFF_MESSAGE =
  'Garmin data comes from the local dev server. Run the app with npm run dev (or npm run preview) to see it.';

async function load(refresh: boolean): Promise<GarminState> {
  let res: Response;
  try {
    res = await fetch(`/api/garmin${refresh ? '?refresh=1' : ''}`, { headers: { Accept: 'application/json' } });
  } catch {
    return { status: 'error', message: 'Could not reach the local server. Is npm run dev still running?' };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // A static host answers with index.html or a 404 page: there is no Garmin endpoint here.
    return { status: 'off', message: OFF_MESSAGE };
  }
  const b = (body ?? {}) as { error?: string; message?: string };
  if (res.status === 503 && b.error === 'no-key') return { status: 'off', message: b.message ?? OFF_MESSAGE };
  if (!res.ok) return { status: 'error', message: b.message ?? `Garmin request failed (HTTP ${res.status}).` };
  return { status: 'ready', data: body as GarminSnapshot, refreshing: false };
}

/** The Garmin snapshot from /api/garmin, with a refresh that keeps the old data on screen. */
export function useGarmin() {
  const [state, setState] = useState<GarminState>({ status: 'loading' });
  const busy = useRef(false);

  const run = useCallback(async (refresh: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setState((s) => (s.status === 'ready' ? { ...s, refreshing: true } : { status: 'loading' }));
    const next = await load(refresh);
    busy.current = false;
    // A failed refresh keeps the data you already have, and says why.
    setState((prev) =>
      next.status !== 'ready' && prev.status === 'ready' && refresh
        ? { ...prev, refreshing: false, error: next.status === 'error' || next.status === 'off' ? next.message : undefined }
        : next,
    );
  }, []);

  useEffect(() => {
    void run(false);
  }, [run]);

  return { state, refresh: useCallback(() => run(true), [run]) };
}
