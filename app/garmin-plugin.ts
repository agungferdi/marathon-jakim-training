// Serves /api/garmin from the local Vite dev and preview servers (npm run dev / preview).
// The logic lives in server/garmin.ts and is shared with the Vercel function in api/garmin.ts.
// Keys are read from app/.env.local. Locally a passcode is optional: set GARMIN_PASSCODE to require one.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv, type Connect, type Plugin } from 'vite';
import { PASSCODE_HEADER, configFromEnv, createGarminService } from './server/garmin.js';

export function garminPlugin(): Plugin {
  let service: ReturnType<typeof createGarminService> | null = null;

  const handler: Connect.NextHandleFunction = (req: IncomingMessage, res: ServerResponse, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/garmin' || !service) return next();
    const header = req.headers[PASSCODE_HEADER];
    void service.handle(url, Array.isArray(header) ? header[0] : (header ?? null)).then(({ status, body }) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    });
  };

  return {
    name: 'garmin-personal-api',
    configResolved(config) {
      service = createGarminService(configFromEnv(loadEnv(config.mode, config.envDir || config.root, ''), false));
    },
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
