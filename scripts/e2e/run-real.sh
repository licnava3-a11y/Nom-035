#!/usr/bin/env bash
set -Eeuo pipefail
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
if [[ ${1:-} != --sanitized ]]; then
  OUT=${1:?Usage: run-real.sh OUTPUT_DIR [3306|13309] [playwright arguments...]}
  PORT=${2:-3306}
  shift; [[ $# -eq 0 ]] || shift
  [[ $PORT == 3306 || $PORT == 13309 ]] || { echo 'Only isolated E2E database ports allowed' >&2; exit 64; }
  [[ $OUT == /* && $OUT != "$ROOT" && $OUT != "$ROOT/"* ]] || { echo 'Output must be outside project' >&2; exit 64; }
  mkdir -p -- "$OUT"
  NODE=$(readlink -f "$(command -v node)")
  exec env -i HOME="$HOME" USER="$(id -un)" PATH="$(dirname "$NODE"):/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    LANG=C.UTF-8 CI=true NODE_ENV=test E2E_REAL_AUTH=true E2E_DB_DISPOSABLE=true \
    E2E_ISOLATED_RUNNER=true EMAIL_ENABLED=false \
    DATABASE_URL="mysql://nom035_e2e_user:isolated_e2e_db_only@127.0.0.1:$PORT/nom035_e2e_test" \
    E2E_ADMIN_EMAIL=admin-e2e@example.invalid E2E_ADMIN_PASSWORD=synthetic-e2e-login-only-2026 \
    JWT_SECRET=synthetic-e2e-jwt-only-never-production-2026 LOCAL_AUTH=true \
    VITE_APP_ID=nom035-e2e-test VITE_OAUTH_PORTAL_URL=https://127.0.0.1:3443 \
    OAUTH_SERVER_URL=http://127.0.0.1:9 APP_PUBLIC_URL=https://127.0.0.1:3443 \
    VITE_ANALYTICS_ENDPOINT= VITE_ANALYTICS_WEBSITE_ID= \
    DOTENV_CONFIG_PATH=/dev/null E2E_OUTPUT_DIR="$OUT" \
    bash "$ROOT/scripts/e2e/run-real.sh" --sanitized "$ROOT" "$OUT" "$@"
fi
shift
ROOT=$1; OUT=$2; shift 2
SERVER_PID=
PROXY_PID=
TEST_PID=
WORK=
cleanup() {
  STATUS=$?
  trap - EXIT INT TERM
  set +e
  if [[ -n $TEST_PID ]]; then
    kill -TERM -- "-$TEST_PID" 2>/dev/null
    for _ in $(seq 1 30); do kill -0 -- "-$TEST_PID" 2>/dev/null || break; sleep .1; done
    kill -KILL -- "-$TEST_PID" 2>/dev/null || true
    wait "$TEST_PID" 2>/dev/null || true
  fi
  if [[ -n $PROXY_PID ]]; then
    kill -TERM -- "-$PROXY_PID" 2>/dev/null
    wait "$PROXY_PID" 2>/dev/null || true
  fi
  if [[ -n $SERVER_PID ]]; then
    kill -TERM -- "-$SERVER_PID" 2>/dev/null
    for _ in $(seq 1 100); do kill -0 -- "-$SERVER_PID" 2>/dev/null || break; sleep .1; done
    kill -KILL -- "-$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  [[ -z $WORK ]] || rm -rf -- "$WORK"
  printf 'server_process_group_cleaned=true\nworktree_removed=true\nexit=%s\n' "$STATUS" > "$OUT/runner-cleanup.log"
  cat "$OUT/runner-cleanup.log"
  exit "$STATUS"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
node "$ROOT/scripts/e2e/guard.mjs" > "$OUT/guard.log"
rm -rf -- "$OUT/playwright-report" "$OUT/test-results"
rm -f -- "$OUT/http-auth-evidence.json" "$OUT/http-auth-verification.log"
# Never reuse an existing server; production preview on the host is untouched
# when this runner is invoked in the local network namespace.
node --input-type=module -e 'import net from "node:net"; const s=net.createServer(); s.on("error",()=>process.exit(65)); s.listen(3000,"127.0.0.1",()=>s.close());'
node --input-type=module -e 'import net from "node:net"; const s=net.createServer(); s.on("error",()=>process.exit(65)); s.listen(3443,"127.0.0.1",()=>s.close());'
WORK=$(mktemp -d "$OUT/worktree.XXXXXX")
node "$ROOT/scripts/e2e/prepare-worktree.mjs" "$ROOT" "$WORK" > "$OUT/worktree.log"
cd "$WORK"
node --test scripts/e2e/guard.test.mjs > "$OUT/guard-tests.log" 2>&1
printf 'schema push starting UTC: '; date -u +%FT%TZ
timeout 240 node node_modules/drizzle-kit/bin.cjs push --force --config=drizzle.config.ts > "$OUT/schema-push.log" 2>&1
node node_modules/tsx/dist/cli.mjs scripts/e2e/seed.ts > "$OUT/seed.log" 2>&1
printf 'synthetic seed complete; collecting unchanged E2E specs\n'
node node_modules/@playwright/test/cli.js test --config=scripts/e2e/playwright.real.config.ts --list "$@" > "$OUT/collection.log" 2>&1
# Start once, with development only for Vite. dotenv is explicitly disabled and
# the disposable worktree has no .env files. All external service keys are absent.
NODE_ENV=development NODE_OPTIONS=--max-old-space-size=4096 setsid node node_modules/tsx/dist/cli.mjs server/_core/index.ts > "$OUT/server.log" 2>&1 &
SERVER_PID=$!
READY=false
for _ in $(seq 1 240); do
  if curl --fail --silent http://127.0.0.1:3000/api/health >/dev/null; then READY=true; break; fi
  kill -0 "$SERVER_PID" 2>/dev/null || { echo 'E2E server exited before readiness' >&2; exit 70; }
  sleep .5
done
[[ $READY == true ]] || { echo 'E2E server readiness timeout' >&2; exit 71; }
# Backend's actual SameSite=None cookie requires a secure browser origin.
# Terminate synthetic local TLS, exactly as a deployment reverse proxy would;
# never alter production cookie policy or insert fabricated browser cookies.
mkdir -m 700 "$WORK/e2e-tls"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$WORK/e2e-tls/key.pem" \
  -out "$WORK/e2e-tls/cert.pem" -days 1 -subj '/CN=127.0.0.1' \
  -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' > "$OUT/tls-init.log" 2>&1
chmod 600 "$WORK/e2e-tls/key.pem"
setsid node scripts/e2e/tls-proxy.mjs "$WORK/e2e-tls/cert.pem" "$WORK/e2e-tls/key.pem" > "$OUT/tls-proxy.log" 2>&1 &
PROXY_PID=$!
READY=false
for _ in $(seq 1 60); do
  if curl --insecure --fail --silent https://127.0.0.1:3443/api/health >/dev/null; then READY=true; break; fi
  kill -0 "$PROXY_PID" 2>/dev/null || exit 72
  sleep .2
done
[[ $READY == true ]] || exit 73
node scripts/e2e/verify-http-auth.mjs > "$OUT/http-auth-verification.log" 2>&1
printf 'real HTTP login/cookie/auth.me verified; running Playwright\n'
setsid node node_modules/@playwright/test/cli.js test --config=scripts/e2e/playwright.real.config.ts "$@" > "$OUT/playwright.log" 2>&1 &
TEST_PID=$!
wait "$TEST_PID"
