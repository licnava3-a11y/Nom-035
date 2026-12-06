import { pathToFileURL } from 'node:url';

/** Pure validation: never connect, write, or print the supplied URL. */
export function assertDisposableDatabase(env = process.env) {
  if (env.NODE_ENV !== 'test' || env.E2E_REAL_AUTH !== 'true' || env.E2E_DB_DISPOSABLE !== 'true') {
    throw new Error('E2E writes require NODE_ENV=test and explicit real-auth/disposable markers');
  }
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { throw new Error('E2E database URL is required'); }
  if (url.protocol !== 'mysql:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('E2E database must use mysql on loopback');
  }
  if (!/^\/nom035_(?:e2e|test)(?:_[a-z0-9]+)*$/.test(url.pathname) || url.search || url.hash) {
    throw new Error('E2E database must have a dedicated nom035_e2e/test name');
  }
  if (!url.username || !url.password || !url.port || !/^\d+$/.test(url.port)) {
    throw new Error('E2E database requires an explicit port and synthetic credentials');
  }
  return url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { assertDisposableDatabase(); console.log('Disposable loopback E2E database guard: OK'); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
