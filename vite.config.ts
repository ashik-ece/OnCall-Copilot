import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/web/ui',
  plugins: [react()],
  build: { outDir: '../../../dist/ui', emptyOutDir: true },
  // `npm run web:dev` serves the page with reload and forwards the API to `npm run web`.
  server: { proxy: { '/api': 'http://127.0.0.1:8788' } },
});
