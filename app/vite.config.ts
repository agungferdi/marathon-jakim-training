import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { garminPlugin } from './garmin-plugin.ts';

export default defineConfig({
  plugins: [react(), garminPlugin()],
});
