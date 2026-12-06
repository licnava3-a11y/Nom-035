import { defineConfig } from '@playwright/test';
import path from 'node:path';
import original from '../../playwright.config';

const output = process.env.E2E_OUTPUT_DIR;
if (!output) throw new Error('E2E_OUTPUT_DIR required');
export default defineConfig({
  ...original,
  testDir: path.resolve(import.meta.dirname, '../../tests/e2e'),
  webServer: undefined, // The guarded runner owns the only server lifecycle.
  workers: 1,
  retries: 0,
  outputDir: path.join(output, 'test-results'),
  reporter: [
    ['html', { outputFolder: path.join(output, 'playwright-report'), open: 'never' }],
    ['list'],
    ['json', { outputFile: path.join(output, 'test-results/results.json') }],
  ],
  use: {
    ...original.use,
    baseURL: 'https://127.0.0.1:3443',
    ignoreHTTPSErrors: true, // Synthetic self-signed loopback TLS only.
    trace: 'off', // Login requests/session tokens must never enter artifacts.
    video: 'off',
  },
});
