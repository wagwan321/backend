import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// "npm run dev" for screens that reload as you edit; it talks to "npm run server".
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  server: { port: 4700, proxy: { '/api': 'http://127.0.0.1:4600' } },
});
