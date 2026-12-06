import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { assertDisposableDatabase } from './guard.mjs';
assertDisposableDatabase();
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ baseURL: 'https://127.0.0.1:3443', ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const errors = []; const failures = [];
  page.on('pageerror', error => errors.push(error.message.replace(/eyJ[A-Za-z0-9_.-]+/g, '[redacted]')));
  page.on('requestfailed', req => failures.push({ path: new URL(req.url()).pathname, error: req.failure()?.errorText }));
  page.on('response', res => { if (res.status() >= 400) failures.push({ path: new URL(res.url()).pathname, status: res.status() }); });
  const login = await context.request.post('/api/auth/login', { data: { email: process.env.E2E_ADMIN_EMAIL, password: process.env.E2E_ADMIN_PASSWORD } });
  const cookies = await context.cookies();
  await page.goto('/dashboard');
  await page.waitForTimeout(8000);
  const report = { loginStatus: login.status(), sessionCookieRetained: cookies.some(c => c.name === 'app_session_id'),
    errors, failures, rootText: (await page.locator('#root').innerText()).slice(0, 500), urlPath: new URL(page.url()).pathname };
  writeFileSync(process.env.E2E_OUTPUT_DIR + '/ui-diagnostic.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally { await browser.close(); }
