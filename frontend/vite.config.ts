import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { webSecurityHeaders } from './security-headers.ts';

// In development the web app and the API look like one site: Vite forwards /api to the local API,
// so the browser never needs cross-site settings. In AWS, CloudFront does the same (DEPLOYMENT.md).
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // API_URL lets the end-to-end tests point at their own API; normally the local API on port 3000.
    proxy: { '/api': process.env.API_URL ?? 'http://127.0.0.1:3000' },
  },
  // `vite preview` serves the production build with the same protective headers CloudFront will send.
  preview: { host: '127.0.0.1', headers: webSecurityHeaders(process.env.VITE_COGNITO_DOMAIN || undefined), proxy: { '/api': process.env.API_URL ?? 'http://127.0.0.1:3000' } },
  build: { sourcemap: false },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    testTimeout: 30_000,
  },
});
