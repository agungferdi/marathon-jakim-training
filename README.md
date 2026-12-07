# Road to JAKIM 2027

A 29-week marathon training block for a sub-3:50 at the Jakarta International Marathon (Sunday 13 June 2027), built as a React calendar app.

- Every day of the calendar shows the session; click it for paces, heart-rate targets, the workout structure and coaching notes.
- Five runs a week: base runs Tue/Thu/Sat, speed on Wednesday, and a Sunday long run that alternates long slow distance with tempo long runs at race pace, building to 30 km.
- Paces and heart-rate zones come from two October 2026 races (HM Malioboro 1:52:34, JRF Marathon 4:06:52).

## Run it

```bash
cd app
npm install
npm run dev     # http://localhost:5173
npm test        # plan checks
npm run build
```

Add `?today=2027-03-03` to the URL to preview the app on another date. The plan itself lives in `app/src/plan/plan.ts`.

## Garmin and Supabase

The **From your watch** section reads Garmin Connect through Garmin's official
[Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api): a morning
readiness check, sleep, HRV, resting HR, Body Battery, training load (acute vs chronic, computed from
HR-zone time), VO2max, and your Garmin runs checked against the plan. Garmin runs fill the training
log automatically: each planned day you ran gets Garmin's distance, time and heart rate, and any feel
and notes you add are kept.

**Sync my runs** fetches the latest Garmin activities and upserts them into the Supabase table
`garmin_activities` (by Garmin activity id, so re-syncing never duplicates). Opening the app syncs too.

Setup, in `app/.env.local` (git-ignored):

```bash
GARMIN_PERSONAL_API_KEY=GCDC_…          # connect.garmin.com/app/settings/personalApiToken
VITE_SUPABASE_URL=https://<ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_…
SUPABASE_SECRET_KEY=sb_secret_…         # server-only: no VITE_ prefix
```

Create the table once with `supabase/garmin_activities.sql` (Supabase SQL editor). It has Row Level
Security on and no policies, so only the secret key can read or write it.

Garmin and Supabase calls only run server-side, so the keys never reach the browser. The logic is in
`app/server/` and is served two ways:

- **Locally:** the Vite dev/preview server (`app/garmin-plugin.ts`) reads `app/.env.local`.
- **On Vercel:** the function `app/api/garmin.ts`. In Vercel → Project → Settings → Environment
  Variables, add `GARMIN_PERSONAL_API_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and
  **`GARMIN_PASSCODE`**, then redeploy. On Vercel the endpoint refuses to serve without a passcode;
  the site asks for it once per device.
