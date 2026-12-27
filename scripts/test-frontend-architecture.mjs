import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const RESOLVE_EXTENSIONS = [
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs',
  '.json', '.css', '.scss', '.sass', '.md', '.svg', '.png', '.jpg',
  '.jpeg', '.webp', '.gif', '.woff', '.woff2', '.ttf', '.otf',
];

function sourceFiles(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (SOURCE_EXTENSIONS.has(extname(entry.name))) found.push(path);
  }
  return found;
}

function resolvesRelativeImport(fromFile, specifier) {
  const clean = specifier.split(/[?#]/, 1)[0];
  const target = resolve(dirname(fromFile), clean);
  if (existsSync(target)) return true;
  if (extname(target)) return false;
  if (RESOLVE_EXTENSIONS.some((extension) => existsSync(target + extension))) return true;
  return ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs']
    .some((file) => existsSync(join(target, file)));
}

test('all relative imports inside src resolve to a file', () => {
  const importPattern = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']/g;
  const missing = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, 'utf8');
    importPattern.lastIndex = 0;
    let match;
    while ((match = importPattern.exec(text))) {
      const specifier = match[1];
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      if (!resolvesRelativeImport(file, specifier)) {
        missing.push(`${file.replace(ROOT + '/', '')} -> ${specifier}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Unresolved relative imports:\n${missing.join('\n')}`);
});

test('the Zustand store delegates persistence to repositories', () => {
  const store = readFileSync(join(SRC, 'store/useStore.ts'), 'utf8');
  assert.doesNotMatch(store, /\bdb\s*\./, 'the store should not access Dexie tables directly');
  assert.doesNotMatch(store, /\benqueue\s*\(/, 'the store should not enqueue sync writes directly');
});

test('AI app-control tools persist approved guides through the guide repository', () => {
  const tools = readFileSync(join(SRC, 'features/ai/tools/model/aiTools.ts'), 'utf8');
  assert.match(tools, /import \{ saveGuideRow \} from ['"]\.\.\/\.\.\/\.\.\/sprint\/guide\/api\/guideRepository['"]/);
  assert.match(tools, /await saveGuideRow\(row\)/);
  assert.doesNotMatch(tools, /\bdb\s*\.|\benqueue\s*\(/);
});

test('browser approvals use the server-issued single-use token', () => {
  const types = readFileSync(join(SRC, 'shared/types/browser.ts'), 'utf8');
  const tools = readFileSync(join(SRC, 'features/ai/tools/model/aiTools.ts'), 'utf8');
  assert.match(types, /approvalToken\?: string/);
  assert.match(tools, /if \(!result\.approvalToken\)/);
  assert.match(tools, /function withServerApprovalToken/);
  assert.match(tools, /withServerApprovalToken\(action\.value,\s*result\.approvalToken\)/);
  assert.ok(tools.includes("case 'click_at':"));
  assert.ok(tools.includes("case 'select_option':"));
  assert.ok(tools.includes('default:\n      return null;'));
  assert.doesNotMatch(tools, /approved:\s*true/);
  assert.doesNotMatch(tools, /browserAlwaysAllowed/);
});

test('legacy plan, screen and model paths remain compatibility re-exports', () => {
  assert.match(readFileSync(join(SRC, 'data/days.ts'), 'utf8'), /from ['"]\.\/plan\/days['"]/);
  assert.match(readFileSync(join(SRC, 'lib/compute.ts'), 'utf8'), /from ['"]\.\.\/features\/sprint\/day\/model\/compute['"]/);
  assert.match(readFileSync(join(SRC, 'lib/ritualDraft.ts'), 'utf8'), /from ['"]\.\.\/features\/ritual\/model\/ritualDraft['"]/);
  assert.match(readFileSync(join(SRC, 'screens/More.tsx'), 'utf8'), /from ['"]\.\.\/features\/more\/ui\/More['"]/);
});

test('the root bootstrap preserves the router and application error boundary', () => {
  const app = readFileSync(join(SRC, 'App.tsx'), 'utf8');
  assert.match(app, /<HashRouter>/);
  assert.match(app, /<AppErrorBoundary>/);
});

test('the central router preserves all eleven routes and the not-found fallback', () => {
  const router = readFileSync(join(SRC, 'app/router/AppRoutes.tsx'), 'utf8');
  const actual = [...router.matchAll(/<Route path="([^"]+)"/g)].map((match) => match[1]);
  const expected = ['/', '/log', '/money', '/coach', '/guide', '/ai', '/more', '/login', '/ritual', '/evidence', '/settings', '*'];
  assert.deepEqual(actual, expected);
  assert.ok(router.includes('<Route path="*" element={<NotFoundPage />} />'));
});

test('feature routes are lazy-loaded behind an accessible route fallback', () => {
  const router = readFileSync(join(SRC, 'app/router/AppRoutes.tsx'), 'utf8');
  assert.equal(router.split('lazy(() => import(').length - 1, 11);
  assert.ok(router.includes('<Suspense fallback={<RouteLoading />} >') || router.includes('<Suspense fallback={<RouteLoading />}>'));
  assert.match(router, /role="status"/);
  assert.match(router, /aria-live="polite"/);
});
