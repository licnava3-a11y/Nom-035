import { test as base, expect, type Page } from '@playwright/test';
import { COOKIE_NAME } from '../../shared/const';
import { assertDisposableDatabase } from '../../scripts/e2e/guard.mjs';
import { resetSyntheticScenarioData } from '../../scripts/e2e/seed-data';

export const test = base.extend<{ authenticatedPage: Page }>({
  authenticatedPage: async ({ page, baseURL }, use, testInfo) => {
    assertDisposableDatabase();
    if (process.env.E2E_ISOLATED_RUNNER !== 'true' || testInfo.config.workers !== 1 ||
        baseURL !== 'https://127.0.0.1:3443') {
      throw new Error('Real-auth E2E fixture requires the isolated TLS runner with one worker');
    }
    const email = process.env.E2E_ADMIN_EMAIL;
    const password = process.env.E2E_ADMIN_PASSWORD;
    if (!email?.endsWith('@example.invalid') || !password) {
      throw new Error('Synthetic E2E admin credentials are required');
    }
    // The real runner has one worker. Each test gets new legitimate scenario
    // rows, including FK children, so mutations never leak across projects.
    await resetSyntheticScenarioData();
    // BrowserContext.request shares the cookie jar with the browser. Never add
    // cookies, sign JWTs, intercept routes, or load cached authentication state.
    const request = page.context().request;
    const mode = await request.get('/api/auth/mode');
    expect(mode.status(), 'real local-auth mode status').toBe(200);
    expect((await mode.json()).localAuthEnabled).toBe(true);
    const login = await request.post('/api/auth/login', { data: { email, password } });
    expect(login.status(), 'real HTTP login status').toBe(200);
    const body = await login.json();
    expect(body.success, 'real HTTP login success').toBe(true);
    expect(Number.isSafeInteger(body.user?.id) && body.user.id > 0, 'dynamic synthetic user ID').toBe(true);
    expect(body.user?.email).toBe(email);
    expect(body.user?.role).toBe('admin');
    const emitted = login.headersArray().some(header =>
      header.name.toLowerCase() === 'set-cookie' && header.value.startsWith(`${COOKIE_NAME}=`));
    expect(emitted, 'backend emitted a session Set-Cookie').toBe(true);
    const cookie = (await page.context().cookies(baseURL)).find(item => item.name === COOKIE_NAME);
    expect(Boolean(cookie?.value), 'browser context retained the backend cookie').toBe(true);
    expect(cookie?.httpOnly, 'backend session cookie is HttpOnly').toBe(true);
    const me = await request.get('/api/trpc/auth.me');
    expect(me.status(), 'real auth.me status').toBe(200);
    const envelope = await me.json();
    const user = envelope.result?.data?.json ?? envelope.result?.data;
    expect(user?.id, 'auth.me matches the dynamic login user').toBe(body.user.id);
    expect(user?.email).toBe(email);
    expect(user?.role).toBe('admin');
    // Evidence is deliberately limited to non-sensitive metadata. In particular
    // do not attach response bodies, password hashes, cookie values or tokens.
    await testInfo.attach('real-http-authentication', {
      contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ loginStatus: login.status(), setCookieEmitted: emitted,
        cookieRetained: true, httpOnly: cookie?.httpOnly, authMeStatus: me.status(),
        userId: user.id, role: user.role, identityMatches: true })),
    });
    await use(page);
  },
});
export { expect };
