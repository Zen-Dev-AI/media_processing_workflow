import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.spec.ts'],
    // The first test in each file synthesizes the CDK app, which takes a few
    // seconds and longer when `pnpm turbo test` runs every workspace at once;
    // Vitest's 5 s default then times out.
    testTimeout: 30_000,
  },
});
