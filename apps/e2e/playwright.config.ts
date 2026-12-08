import { defineConfig, devices } from '@playwright/test';
import {
  API_PORT,
  API_URL,
  TEST_AWS_ENV,
  TEST_DATABASE_URL,
  TEST_INGEST_QUEUE_URL,
  TEST_MEDIA_BUCKET,
  TEST_TASK_QUEUE,
  WEB_PORT,
  WEB_URL,
} from './setup/env.js';

export default defineConfig({
  testDir: './tests',
  globalSetup: './setup/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL: WEB_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // Dedicated servers on their own ports, never reused, so a running
  // `pnpm dev` (and its database) is left alone.
  webServer: [
    {
      command: 'pnpm --filter @repo/api build && pnpm --filter @repo/api start',
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        API_PORT: String(API_PORT),
        DATABASE_URL: TEST_DATABASE_URL,
        CORS_ORIGIN: WEB_URL,
        TEMPORAL_TASK_QUEUE: TEST_TASK_QUEUE,
        ...TEST_AWS_ENV,
        INGEST_QUEUE_URL: TEST_INGEST_QUEUE_URL,
        INGESTION_ENABLED: 'true',
      },
    },
    {
      // The worker serves no HTTP, so wait for its "polling" log line instead.
      // It needs Temporal and LocalStack from `docker compose up`, and
      // ffprobe (FFmpeg) on PATH or at FFPROBE_PATH.
      command:
        'pnpm --filter @repo/worker build && pnpm --filter @repo/worker start',
      wait: { stdout: /Polling task queue/ },
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        DATABASE_URL: TEST_DATABASE_URL,
        TEMPORAL_TASK_QUEUE: TEST_TASK_QUEUE,
        ...TEST_AWS_ENV,
        MEDIA_BUCKET: TEST_MEDIA_BUCKET,
        FFPROBE_PATH: process.env.FFPROBE_PATH ?? 'ffprobe',
      },
    },
    {
      // --bypass-lock: Vite refuses a second dev server for the same project
      // by default; this lets the suite run while `pnpm dev` is up.
      command: `pnpm --filter @repo/web exec vite dev --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        VITE_API_URL: API_URL,
      },
    },
  ],
});
