import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, existsSync, symlinkSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';

const [rootArg, destinationArg] = process.argv.slice(2);
if (!rootArg || !destinationArg) throw new Error('Source and disposable destination required');
const root = resolve(rootArg);
const destination = resolve(destinationArg);
if (destination === root || destination.startsWith(`${root}/`)) throw new Error('Worktree must be outside the source project');
const candidates = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
const newSource = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '-z', '--', 'client/src', 'server', 'shared'], { cwd: root })
  .toString().split('\0').filter(file => /\.(?:ts|tsx|js|jsx|css)$/.test(file));
candidates.push(...newSource);
// Include owned new files without copying arbitrary untracked/private files.
for (const path of ['scripts/e2e', 'tests/fixtures/authenticated.ts', 'tests/fixtures/trpc-envelope.ts']) {
  if (existsSync(resolve(root, path))) candidates.push(path);
}
const denied = /(^|\/)(?:\.env(?:\..*)?|[^/]*(?:secret|credential)[^/]*|node_modules|\.git|\.manus-logs|playwright-report|test-results|reports|\.dev-server\.pid)(\/|$)/i;
let copied = 0;
for (const file of [...new Set(candidates)]) {
  if (denied.test(file) || file.split('/').some(part => part.startsWith('.') && part !== '.github')) continue;
  const source = resolve(root, file);
  if (!existsSync(source) || lstatSync(source).isSymbolicLink()) continue;
  const target = resolve(destination, file);
  if (relative(destination, target).startsWith('..')) throw new Error('Invalid worktree file path');
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true, filter: src => !denied.test(relative(root, src)) });
  copied++;
}
// A private dependency facade keeps Vite's .vite cache and other generated
// node_modules state outside the original project. Installed packages only
// are linked, while execution never invokes pnpm in the disposable worktree.
const modules = resolve(destination, 'node_modules');
mkdirSync(modules, { recursive: true });
for (const entry of readdirSync(resolve(root, 'node_modules'), { withFileTypes: true })) {
  if (entry.name.startsWith('.') && entry.name !== '.pnpm') continue;
  const source = resolve(root, 'node_modules', entry.name);
  if (!existsSync(source)) continue;
  symlinkSync(realpathSync(source), resolve(modules, entry.name), 'dir');
}
console.log(`Sanitized disposable worktree prepared (${copied} entries; no environment/credential files)`);
