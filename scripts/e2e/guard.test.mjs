import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertDisposableDatabase } from './guard.mjs';
const valid = { NODE_ENV: 'test', E2E_REAL_AUTH: 'true', E2E_DB_DISPOSABLE: 'true',
  DATABASE_URL: 'mysql://synthetic:synthetic@127.0.0.1:13309/nom035_e2e_test' };

test('accepts explicit disposable loopback test URLs', () => {
  assert.equal(assertDisposableDatabase(valid).hostname, '127.0.0.1');
  for (const host of ['localhost', '[::1]']) assert.doesNotThrow(() =>
    assertDisposableDatabase({ ...valid, DATABASE_URL: `mysql://test:test@${host}:3306/nom035_test` }));
});
for (const field of ['NODE_ENV', 'E2E_REAL_AUTH', 'E2E_DB_DISPOSABLE', 'DATABASE_URL']) {
  test(`rejects missing ${field} before any connection`, () => {
    const env = { ...valid }; delete env[field]; assert.throws(() => assertDisposableDatabase(env));
  });
}
for (const url of [
  'mysql://test:test@production.example:3306/nom035_e2e_test',
  'mysql://test:test@127.0.0.1:3306/nom035',
  'mysql://test:test@127.0.0.1:3306/production_e2e',
  'mysql://test:test@127.0.0.1:3306/nom035_e2e_test?socketPath=/tmp/prod',
  'mysql://test:test@127.0.0.1:3306/nom035_e2e_test#unsafe',
  'mysql://test:test@127.0.0.1/nom035_e2e_test',
  'postgres://test:test@127.0.0.1:3306/nom035_test',
  'mysql://test@127.0.0.1:3306/nom035_test',
]) test('rejects unsafe URL variant without exposing it', () => assert.throws(() => assertDisposableDatabase({ ...valid, DATABASE_URL: url })));

test('never embeds the supplied URL in validation errors', () => {
  assert.throws(() => assertDisposableDatabase({ ...valid, DATABASE_URL: 'mysql://private:NEVER_LOG@remote:3306/prod' }),
    error => !error.message.includes('NEVER_LOG') && !error.message.includes('private'));
});
test('rejects development or production writes', () => {
  for (const NODE_ENV of ['development', 'production']) assert.throws(() => assertDisposableDatabase({ ...valid, NODE_ENV }));
});
test('CI isolates MySQL 8.4 and uses a sanitized real-auth runner, not secrets', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci-e2e-tests.yml', import.meta.url), 'utf8');
  assert.match(workflow, /image: mysql:8\.4/);
  assert.match(workflow, /MYSQL_DATABASE: nom035_e2e_test/);
  assert.match(workflow, /scripts\/e2e\/run-real\.sh/);
  assert.match(workflow, /node --test scripts\/e2e\/guard\.test\.mjs/);
  assert.doesNotMatch(workflow, /secrets\.|DATABASE_URL.*\$\{|continue-on-error|--pass-with-no-tests/);
  assert.match(workflow, /pnpm exec playwright install --with-deps chromium firefox webkit/);
});

test('runner clears inherited environment and executes installed CLIs without pnpm mutation', () => {
  const runner = readFileSync(new URL('./run-real.sh', import.meta.url), 'utf8');
  assert.match(runner, /exec env -i/);
  assert.match(runner, /E2E_ISOLATED_RUNNER=true EMAIL_ENABLED=false/);
  assert.match(runner, /DATABASE_URL="mysql:\/\/nom035_e2e_user:isolated_e2e_db_only@127\.0\.0\.1:\$PORT\/nom035_e2e_test"/);
  assert.match(runner, /DOTENV_CONFIG_PATH=\/dev\/null/);
  assert.match(runner, /node node_modules\/drizzle-kit\/bin\.cjs push --force/);
  assert.match(runner, /node node_modules\/@playwright\/test\/cli\.js test/);
  assert.doesNotMatch(runner, /pnpm exec|source .*\.env|BUILT_IN_FORGE_API_KEY|SMTP_PASS|AWS_SECRET/);
});

test('TLS proxy forwards to the real server without inventing sessions or responses', () => {
  const proxy = readFileSync(new URL('./tls-proxy.mjs', import.meta.url), 'utf8');
  assert.match(proxy, /https\.createServer/);
  assert.match(proxy, /hostname: '127\.0\.0\.1', port: 3000/);
  assert.match(proxy, /'x-forwarded-proto': 'https'/);
  assert.doesNotMatch(proxy, /SignJWT|jwtSign|setCookie|auth\/login|storageState|addCookies/);
});

test('real fixture requires single-worker isolated TLS and backend cookie/auth.me', () => {
  const fixture = readFileSync(new URL('../../tests/fixtures/authenticated.ts', import.meta.url), 'utf8');
  assert.match(fixture, /testInfo\.config\.workers !== 1/);
  assert.match(fixture, /E2E_ISOLATED_RUNNER/);
  assert.match(fixture, /baseURL !== 'https:\/\/127\.0\.0\.1:3443'/);
  assert.match(fixture, /request\.post\('\/api\/auth\/login'/);
  assert.match(fixture, /request\.get\('\/api\/trpc\/auth\.me'/);
  assert.match(fixture, /page\.context\(\)\.cookies/);
  assert.doesNotMatch(fixture, /page\.route|context\.route|addCookies|SignJWT|mockedAuthPage|localStorage\.setItem/);
});

test('scenario reset validates before connecting and preserves FK checks', () => {
  const seed = readFileSync(new URL('./seed-data.ts', import.meta.url), 'utf8');
  assert.ok(seed.indexOf('assertDisposableDatabase();') < seed.indexOf('mysql.createConnection'));
  assert.match(seed, /information_schema\.KEY_COLUMN_USAGE/);
  assert.match(seed, /connection\.beginTransaction/);
  assert.match(seed, /connection\.rollback/);
  assert.doesNotMatch(seed, /SET FOREIGN_KEY_CHECKS|TRUNCATE TABLE|DROP DATABASE|\/api\/test\/login/);
});

test('runner always owns and cleans server, TLS proxy, Playwright and worktree', () => {
  const runner = readFileSync(new URL('./run-real.sh', import.meta.url), 'utf8');
  assert.match(runner, /trap cleanup EXIT/);
  for (const name of ['SERVER_PID', 'PROXY_PID', 'TEST_PID']) assert.match(runner, new RegExp('kill -TERM -- "-\\$' + name + '"'));
  assert.match(runner, /rm -rf -- "\$WORK"/);
  assert.match(runner, /rm -f -- "\$OUT\/http-auth-evidence\.json"/);
});
