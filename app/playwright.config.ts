import { defineConfig, devices } from '@playwright/test'

// Runs against the production build (vite preview) with mock data, so the flows are deterministic. Chrome is used
// through `channel: 'chrome'` (the system browser), not a downloaded Chromium, with a fresh profile per context.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4174',
    channel: 'chrome',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1360, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'], channel: 'chrome' }, testMatch: /smoke\.spec\.ts/ },
  ],
  webServer: {
    // The pm-AMM build: only the sunset pm-AMM flows (pmamm, off by default since 3 Dec) are on, so smoke.spec.ts and
    // flow.spec.ts keep testing them and check that the venue features stay hidden. .env.production turns the venue
    // features on for releases; the venue specs build their own flagged previews (venue-flow.spec.ts, flag-preview.ts).
    env: { VITE_FEATURES: 'pmamm' },
    command: 'npm run build && npx vite preview --port 4174 --strictPort',
    port: 4174,
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
