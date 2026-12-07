import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { garminPlugin } from './garmin-plugin.js';

export default defineConfig({
  plugins: [react(), garminPlugin()],
});
