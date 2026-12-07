import { useCallback, useEffect, useRef, useState } from 'react';
import type { GarminSnapshot, GarminState } from './types';

const OFF_MESSAGE =
  'Garmin data comes from the server at /api/garmin, which isn’t available here. Run the app with npm run dev, or deploy it to Vercel with the api folder.';
const PASSCODE_KEY = 'jakim-garmin-passcode';

const readPasscode = () => {
  try {
    return localStorage.getItem(PASSCODE_KEY) ?? '';
  } catch {
    return '';
  }
};
const writePasscode = (v: string) => {
  try {
    if (v) localStorage.setItem(PASSCODE_KEY, v);
    else localStorage.removeItem(PASSCODE_KEY);
  } catch {
    /* storage blocked: the passcode lasts until the page is closed */
  }
};

async function load(refresh: boolean, passcode: string): Promise<GarminState> {
  let res: Response;
  try {
    res = await fetch(`/api/garmin${refresh ? '?refresh=1' : ''}`, {
      headers: { Accept: 'application/json', ...(passcode ? { 'x-garmin-passcode': passcode } : {}) },
    });
  } catch {
    return { status: 'error', message: 'Could not reach the server. Check your connection and try again.' };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // A static host answers with index.html or a 404 page: there is no Garmin endpoint here.
    return { status: 'off', message: OFF_MESSAGE };
  }
  const b = (body ?? {}) as { error?: string; message?: string; wrong?: boolean };
  if (res.status === 401 && b.error === 'passcode') return { status: 'locked', wrong: !!b.wrong };
  if (res.status === 404) return { status: 'off', message: OFF_MESSAGE };
  if (res.status === 503 && (b.error === 'no-key' || b.error === 'no-passcode')) {
    return { status: 'off', message: b.message ?? OFF_MESSAGE };
  }
  if (!res.ok) return { status: 'error', message: b.message ?? `Garmin request failed (HTTP ${res.status}).` };
  return { status: 'ready', data: body as GarminSnapshot, refreshing: false };
}

/** The Garmin snapshot from /api/garmin, with a refresh that keeps the old data on screen. */
export function useGarmin() {
  const [state, setState] = useState<GarminState>({ status: 'loading' });
  const busy = useRef(false);
  const passcode = useRef(readPasscode());

  const run = useCallback(async (refresh: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setState((s) => (s.status === 'ready' ? { ...s, refreshing: true } : { status: 'loading' }));
    const next = await load(refresh, passcode.current);
    busy.current = false;
    if (next.status === 'locked' && passcode.current) {
      // the saved passcode no longer works (changed on the server): forget it
      passcode.current = '';
      writePasscode('');
    }
    // A failed refresh keeps the data you already have, and says why.
    setState((prev) =>
      (next.status === 'off' || next.status === 'error') && prev.status === 'ready' && refresh
        ? { ...prev, refreshing: false, error: next.message }
        : next,
    );
  }, []);

  useEffect(() => {
    void run(false);
  }, [run]);

  const unlock = useCallback(
    (code: string) => {
      passcode.current = code.trim();
      writePasscode(passcode.current);
      void run(false);
    },
    [run],
  );

  const lock = useCallback(() => {
    passcode.current = '';
    writePasscode('');
    setState({ status: 'locked', wrong: false });
  }, []);

  return {
    state,
    refresh: useCallback(() => run(true), [run]),
    unlock,
    lock,
    /** true when this device has a saved passcode */
    hasPasscode: () => !!passcode.current,
  };
}
