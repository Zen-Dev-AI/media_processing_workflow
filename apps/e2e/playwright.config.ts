import { defineConfig, devices } from '@playwright/test';
import {
  API_PORT,
  API_URL,
  apiAwsEnv,
  E2E_JWT_SECRET,
  loadE2eStage,
  TEST_DATABASE_URL,
  TEMPORAL_ADDRESS,
  TEMPORAL_NAMESPACE,
  TEST_TASK_QUEUE,
  WEB_PORT,
  WEB_URL,
  workerAwsEnv,
} from './setup/env.js';

// The web servers start before global setup, so a missing stage has to stop
// the run here, with the deploy step, rather than as a server env error.
const stage = loadE2eStage();

export default defineConfig({
  testDir: './tests',
  globalSetup: './setup/global-setup.ts',
  globalTeardown: './setup/global-teardown.ts',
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
        // The same server global teardown cleans, whatever the apps' .env
        // files point at; the local dev server needs no API key.
        TEMPORAL_ADDRESS,
        TEMPORAL_NAMESPACE,
        TEMPORAL_API_KEY: '',
        TEMPORAL_TASK_QUEUE: TEST_TASK_QUEUE,
        ...apiAwsEnv(stage),
        INGESTION_ENABLED: 'true',
        // A test-only signing key: the suite's tokens never leave this run.
        JWT_SECRET: E2E_JWT_SECRET,
        // Every test signs up and signs in from one IP, so the per-IP default
        // limit is raised; the per-account limit stays as in production, and
        // each test uses its own email.
        THROTTLE_LIMIT: '100000',
        // No development user: the API reads apps/api/.env too, and tests
        // start from a database without it (openspec add-dev-user D7).
        DEV_USER_EMAIL: '',
        DEV_USER_PASSWORD: '',
      },
    },
    {
      // The worker serves no HTTP, so wait for its "polling" log line instead.
      // It needs Temporal from `docker compose up`, the e2e AWS stage, and
      // FFmpeg (ffprobe and ffmpeg) on PATH or at FFPROBE_PATH / FFMPEG_PATH.
      // Its transcode queue is `<TEMPORAL_TASK_QUEUE>-transcode`, and its
      // reconcile Schedule is named after its queue, so neither touches dev's.
      command:
        'pnpm --filter @repo/worker build && pnpm --filter @repo/worker start',
      wait: { stdout: /Polling task queue/ },
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        DATABASE_URL: TEST_DATABASE_URL,
        // The same server global teardown cleans, whatever the apps' .env
        // files point at; the local dev server needs no API key.
        TEMPORAL_ADDRESS,
        TEMPORAL_NAMESPACE,
        TEMPORAL_API_KEY: '',
        TEMPORAL_TASK_QUEUE: TEST_TASK_QUEUE,
        ...workerAwsEnv(stage),
        // No Transcribe in the suite: it stays fast and free, and the step
        // is recorded as skipped (openspec add-captions D7).
        CAPTIONS_ENABLED: 'false',
        FFPROBE_PATH: process.env.FFPROBE_PATH ?? 'ffprobe',
        FFMPEG_PATH: process.env.FFMPEG_PATH ?? 'ffmpeg',
        // No suite test waits on the reconciler; a short interval cleans up
        // after runs ended by hand while debugging.
        RECONCILE_INTERVAL: '30s',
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
        // `vite dev` reads .env.development.local; tests start from an empty
        // sign-in form (openspec add-dev-user D7).
        VITE_DEV_USER_EMAIL: '',
        VITE_DEV_USER_PASSWORD: '',
      },
    },
  ],
});
