// Vercel function for GET /api/garmin. Same logic as the local dev server (server/garmin.ts).
//
// Set these in Vercel → Project → Settings → Environment Variables:
//   GARMIN_PERSONAL_API_KEY   Garmin Connect Personal API key (GCDC_…)
//   GARMIN_PASSCODE           required: the passcode the site asks for
//   SUPABASE_URL              (or VITE_SUPABASE_URL) your Supabase project URL
//   SUPABASE_SECRET_KEY       Supabase secret key (sb_secret_…)
//   GARMIN_TIMEZONE           optional, defaults to Asia/Jakarta
import { PASSCODE_HEADER, configFromEnv, createGarminService } from '../server/garmin.js';

// Module scope: reused while the function instance stays warm (bearer token + 10-minute cache).
const service = createGarminService(configFromEnv(process.env, true));

export async function GET(request: Request): Promise<Response> {
  const { status, body } = await service.handle(new URL(request.url), request.headers.get(PASSCODE_HEADER));
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
