import { defineConfig } from '@playwright/test';

// End-to-end tests drive the built app (out/) through Playwright's Electron
// support. No browsers are downloaded. Run `npm run test:e2e`.
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  // Most waits here are for a batch to finish. Some of that work is slow by
  // design (an Office password attempt takes most of a second), and CI
  // machines are slower still; a generous wait only costs time when a test fails.
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: './test-results',
});
