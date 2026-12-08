import { defineConfig } from 'vitest/config';

// Unit tests for plain modules (session, API client). Node environment: the
// code under test uses fetch, not the DOM.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ['src/**/*.spec.ts'],
  },
});
