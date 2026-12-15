// End-to-end tests: the real Hub from ../server on a clean temporary data directory and the built
// client behind `vite preview`, in two profiles (phone and desktop).
import { mkdirSync, rmSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { API_PORT, API_URL, DATA_DIR, hubEnv, SERVER_DIR, WEB_URL } from './e2e/env.ts';

// workers read this file too (they have TEST_WORKER_INDEX); only the main process resets the data
if (!process.env.TEST_WORKER_INDEX) {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });
}

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { baseURL: WEB_URL, locale: 'ru-RU', trace: 'retain-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: [
    {
      command: 'node e2e/smtp-sink.ts',
      url: 'http://localhost:2527/',
      reuseExistingServer: false,
    },
    {
      command: `node --disable-warning=ExperimentalWarning "${SERVER_DIR}/src/main.ts"`,
      url: `http://localhost:${API_PORT}/api/v1/healthz`,
      env: hubEnv,
      reuseExistingServer: false,
    },
    {
      command: 'pnpm build && pnpm preview --port 4173 --strictPort',
      url: WEB_URL,
      env: { LOOQ_API: API_URL },
      reuseExistingServer: false,
    },
  ],
});
