import { request } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from './guard.mjs';

assertDisposableDatabase();
const baseURL = 'https://127.0.0.1:3443';
const client = await request.newContext({ baseURL, ignoreHTTPSErrors: true });
const unwrap = data => data.result?.data && Object.hasOwn(data.result.data, 'json')
  ? data.result.data.json : data.result?.data;
let stage = 'anonymous auth.me';
try {
  const anon = await client.get('/api/trpc/auth.me');
  assert.equal(anon.status(), 200);
  assert.equal(unwrap(await anon.json()), null);
  stage = 'invalid HTTP login';
  const invalid = await client.post('/api/auth/login', {
    data: { email: process.env.E2E_ADMIN_EMAIL, password: 'deliberately-wrong-e2e-only' } });
  assert.equal(invalid.status(), 401);
  stage = 'valid HTTP login';
  const login = await client.post('/api/auth/login', {
    data: { email: process.env.E2E_ADMIN_EMAIL, password: process.env.E2E_ADMIN_PASSWORD } });
  assert.equal(login.status(), 200);
  const body = await login.json();
  assert.equal(body.success, true);
  assert.ok(Number.isSafeInteger(body.user.id) && body.user.id > 0);
  const setCookie = login.headersArray().some(h => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('app_session_id='));
  assert.equal(setCookie, true);
  const cookie = (await client.storageState()).cookies.find(c => c.name === 'app_session_id');
  assert.ok(cookie?.value);
  assert.equal(cookie.httpOnly, true);
  stage = 'authenticated auth.me';
  const me = await client.get('/api/trpc/auth.me');
  assert.equal(me.status(), 200);
  const user = unwrap(await me.json());
  assert.equal(user.id, body.user.id);
  assert.equal(user.email, process.env.E2E_ADMIN_EMAIL);
  assert.equal(user.role, 'admin');
  stage = 'synthetic terms acceptance';
  const terms = await client.get('/api/trpc/terms.hasAccepted');
  assert.equal(terms.status(), 200);
  assert.equal(unwrap(await terms.json()).accepted, true);
  stage = 'logout and anonymous auth.me';
  const logout = await client.post('/api/auth/logout');
  assert.equal(logout.status(), 200);
  const after = await client.get('/api/trpc/auth.me');
  assert.equal(unwrap(await after.json()), null);
  const evidence = { timestamp: new Date().toISOString(), anonymousAuthMe: null,
    invalidLoginStatus: invalid.status(), loginStatus: login.status(), setCookieEmitted: setCookie,
    cookieRetained: true, httpOnly: cookie.httpOnly, authMeStatus: me.status(),
    syntheticUserId: user.id, role: user.role, identityMatches: true,
    syntheticTermsAccepted: true, logoutStatus: logout.status(), authMeAfterLogout: null };
  writeFileSync(join(process.env.E2E_OUTPUT_DIR, 'http-auth-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
} catch {
  console.error(`Real HTTP authentication verification failed at ${stage} (sensitive responses omitted)`);
  process.exitCode = 1;
} finally { await client.dispose(); }
