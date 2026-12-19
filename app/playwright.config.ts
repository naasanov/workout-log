import { defineConfig } from '@playwright/test';

// E2E_PORT and APP_DIST let parallel runs use their own port and export.
const PORT = Number(process.env.E2E_PORT ?? 4173);

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  outputDir: './test-results',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, browserName: 'chromium' },
  projects: [
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
  ],
  // Serves the exported build (run `pnpm run build:web` first).
  webServer: { command: 'node e2e/serve.mjs', url: `http://localhost:${PORT}/next/showcase`, reuseExistingServer: !process.env.CI, env: { PORT: String(PORT), ...(process.env.APP_DIST ? { APP_DIST: process.env.APP_DIST } : {}) } },
});
