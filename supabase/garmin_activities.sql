-- Garmin activities synced from the training app (app/garmin-plugin.ts).
-- Run once in the Supabase dashboard: SQL Editor → New query → paste → Run.

create table if not exists public.garmin_activities (
  id               bigint primary key,            -- Garmin activity id
  activity_date    date not null,                 -- local calendar day of the start
  start_time       time not null,                 -- local start time
  name             text,
  type             text not null,                 -- running, track_running, strength_training, …
  is_run           boolean not null default false,
  distance_km      numeric(7, 2) not null default 0,
  moving_sec       integer not null default 0,
  elapsed_sec      integer,
  avg_pace_sec_km  integer,                       -- moving pace, seconds per km (runs only)
  avg_hr           smallint,
  max_hr           smallint,
  avg_cadence      smallint,                      -- steps per minute
  elevation_gain_m numeric(7, 1),
  calories         integer,
  avg_power_w      smallint,
  training_effect  text,                          -- AEROBIC_BASE, TEMPO, VO2MAX, …
  aerobic_te       numeric(3, 1),
  anaerobic_te     numeric(3, 1),
  vo2max           numeric(4, 1),
  hr_zone_sec      integer[],                     -- seconds in HR zones 1–5
  plan_session     text,                          -- the JAKIM plan session that day, if any
  raw              jsonb,                         -- full Garmin summary (owner and GPS fields removed)
  synced_at        timestamptz not null default now()
);

create index if not exists garmin_activities_date_idx on public.garmin_activities (activity_date desc);

-- Row Level Security on, with no policies: only the secret key (used by the local
-- dev server) can read or write. The browser's publishable key gets nothing.
alter table public.garmin_activities enable row level security;
