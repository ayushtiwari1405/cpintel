import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Runs against the isolated stack (npm run stack:up).
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:25173';

// Browser tests only; API tests run once.
const browserTests = 'ui/**/*.spec.ts';

// Set by "npm run stack:webkit" to run WebKit from a container.
const webkitFile = path.join(__dirname, '.stack', 'webkit.json');
const webkitServer = fs.existsSync(webkitFile)
  ? { connectOptions: JSON.parse(fs.readFileSync(webkitFile, 'utf8')) } : {};

export default defineConfig({
  testDir: './tests',
  globalSetup: './support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // No retries: bugs must not pass on retry.
  retries: 0,
  workers: process.env.CI ? 2 : 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    // Annotates failures on the pull request.
    ...(process.env.CI ? [['github'] as const] : []),
  ],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'api', testMatch: 'api/**/*.spec.ts' },
    { name: 'chromium', testMatch: browserTests, use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', testMatch: browserTests, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', testMatch: browserTests, use: { ...devices['Desktop Safari'], ...webkitServer } },
  ],
});
