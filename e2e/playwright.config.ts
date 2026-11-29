// End-to-end tests: a real browser, the real web app, the real API and a real database
// (practice_e2e, dummy data only). Separate ports so they never touch your development setup.
// Run with: make e2e (needs the local database from make db-start).
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

export const E2E_IDP_FILE = '/tmp/practice-e2e-idp.json';   // people invited during browser tests
const API_PORT = 3100;
const WEB_PORT = 5174;
const db = process.env.PGHOST ?? '/tmp/practice-pg';
// Local scan storage settings, written by `make storage-start` (scripts/storage_local.sh).
const storageEnvFile = `${process.env.PRACTICE_S3_DIR ?? '/tmp/practice-s3'}/env`;
if (!existsSync(storageEnvFile)) throw new Error('Local scan storage is not set up. Start it first: make storage-start');
const storageEnv = Object.fromEntries(
  readFileSync(storageEnvFile, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);

export default defineConfig({
  testDir: '.',
  globalSetup: './globalSetup.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'node src/server.ts',
      cwd: '../api',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      env: {
        APP_ENV: 'test', AUTH_MODE: 'dev', API_HOST: '127.0.0.1', API_PORT: String(API_PORT),
        APP_DB_HOST: db, APP_DB_PORT: process.env.PGPORT ?? '55432', APP_DB_NAME: 'practice_e2e', APP_DB_USER: 'practice_app',
        ...storageEnv,
        DEV_IDP_FILE: E2E_IDP_FILE,
      },
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      cwd: '../frontend',
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      env: { API_URL: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
