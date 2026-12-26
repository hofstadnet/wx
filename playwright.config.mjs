// Nettlesertestene (tests/e2e/). Siden serveres av `npm run dev` lokalt, og API-et er oppdiktet i testene
// (fixtures.mjs), så testene trenger verken database, nett eller hemmeligheter.
import { defineConfig, devices } from '@playwright/test';

const executablePath = process.env.PW_CHROMIUM || undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.spec.mjs',
  timeout: 30e3,
  retries: 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: 'http://localhost:4342', trace: 'off', launchOptions: { executablePath } },
  projects: [{ name: 'mobil', use: { ...devices['Pixel 7'], launchOptions: { executablePath } } }],
  webServer: { command: 'npm run dev', url: 'http://localhost:4342/', reuseExistingServer: !process.env.CI, timeout: 120e3 },
});
