// Offline unit tests for browser error cleanup, tool chip formatting, Markdown table/<br> rendering, and speakable cleanup.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = fileURLToPath(new URL('../', import.meta.url));
const reactUrl = new URL('../node_modules/react/index.js', import.meta.url).href;
const jsxRuntimeUrl = new URL('../node_modules/react/jsx-runtime.js', import.meta.url).href;

async function loadModule(contents, plugins = []) {
  const { outputFiles } = await build({
    absWorkingDir: root,
    stdin: { contents, resolveDir: root, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    define: { 'import.meta.env': JSON.stringify({}) },
    plugins,
  });
  const code = outputFiles[0].text
    .replace(/from\s*"react"/g, `from "${reactUrl}"`)
    .replace(/from\s*"react\/jsx-runtime"/g, `from "${jsxRuntimeUrl}"`);
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const browserErrors = await loadModule(`export * from './src/lib/browserErrors';`);
const speakableMod = await loadModule(`export { speakable } from './src/lib/speakable';`);
const groqMod = await loadModule(`export { GroqError, extractGroqErrorDetails } from './src/lib/groq';`);
const renderMdMod = await loadModule(`export { default as RenderMd } from './src/components/RenderMd';`);

const mocks = {
  '../store/useStore': `export const useStore = {
    getState: () => globalThis.testApp,
    setState: (patch) => Object.assign(globalThis.testApp, patch(globalThis.testApp)),
  };`,
  './db': `export const db = { guides: { put: async () => {} }, outbox: {}, transaction: async (...args) => args.pop()() };
    export const enqueue = async () => {};
    export const newId = () => 'new-id';`,
  './fileQueue': `export function saveEvidence() { throw new Error('Unexpected evidence write'); }`,
  './browserService': `export const browserContextSnapshot = async () => ({ status: 'ok', url: '', title: '', activeDialog: null, tabs: [], tabCount: 1 }); export const runActiveBrowserAction = async (action) => {
    globalThis.browserActions.push(action);
    if (globalThis.browserThrow) throw new Error(globalThis.browserThrow);
    return globalThis.browserResult;
  };`,
};
const aiToolsMod = await loadModule(`export { executeTool } from './src/lib/aiTools'; export { saveAiPrefs, DEFAULT_AI_PREFS } from './src/lib/aiPrefs';`, [{
  name: 'mock-app',
  setup(builder) {
    builder.onResolve({ filter: /^(\.\.\/store\/useStore|\.\/(db|fileQueue|browserService))$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: mocks[path] }));
  },
}]);

const rawCarrdError =
  'locator.click: Timeout 8000ms exceeded. Call log: \uFFFD[2m - waiting for locator(\'a,button,input,textarea,select,[role="button"],[contenteditable="true"]\').nth(6)\uFFFD[22m \uFFFD[2m  - locator resolved to <a class="locked-widget" data-tooltip-mode="pro-fixed" data-tooltip="Try free for 7 days - click to learn more!"></a>\uFFFD[22m \uFFFD[2m  - attempting click action\uFFFD[22m \uFFFD[2m  2 × waiting for element to be visible, enabled and stable\uFFFD[22m \uFFFD[2m    - element is not visible\uFFFD[22m \uFFFD[2m  - retrying click action\uFFFD[22m \uFFFD[2m  - waiting 100ms\uFFFD[22m \uFFFD[2m  14 × waiting for element to be visible, enabled and stable\uFFFD[22m \uFFFD[2m    - element is not visible\uFFFD[22m \uFFFD[2m  - retrying click action\uFFFD[22m \uFFFD[2m  - waiting 500ms\uFFFD[22m';

beforeEach(() => {
  const storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  });
  globalThis.browserActions = [];
  globalThis.browserThrow = null;
  globalThis.browserResult = { page: { url: 'https://carrd.com/build', title: 'Carrd', text: 'Editor', elements: [] } };
  globalThis.testApp = {
    selectedDay: 1,
    settings: { scenario: 'A', clearance: false },
    completion: {}, evidence: [], rituals: [], touches: [], money: [], guides: {},
  };
  aiToolsMod.saveAiPrefs({ ...aiToolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
});

test('stripAnsiCodes removes real and corrupted ANSI codes while preserving normal brackets', () => {
  const input = 'Error \u001b[2mdim\u001b[22m \uFFFD[2mmore\uFFFD[22m [1] [DONE] [redacted] [function, mcp]';
  const out = browserErrors.stripAnsiCodes(input);
  assert.doesNotMatch(out, /\u001b|\uFFFD|\[2m|\[22m/);
  assert.match(out, /\[1\] \[DONE\] \[redacted\] \[function, mcp\]/);
});

test('formatToolChip cleans legacy saved Playwright ANSI chips from localStorage without touching normal chips', () => {
  const cleanedLegacy = browserErrors.formatToolChip({
    ok: false,
    label: `browser_click failed: ${rawCarrdError}`,
  });
  assert.equal(cleanedLegacy.ok, false);
  assert.equal(cleanedLegacy.label, 'Click timed out (8s) — control is hidden or not clickable yet');
  assert.match(cleanedLegacy.hint, /Inspect the page again/i);
  assert.doesNotMatch(`${cleanedLegacy.label} ${cleanedLegacy.hint}`, /overlay|popup/i);
  assert.doesNotMatch(`${cleanedLegacy.label} ${cleanedLegacy.hint} ${cleanedLegacy.detail}`, /\[2m|\[22m|Call log:|locator\.click|\uFFFD/);

  const overlayChip = browserErrors.formatToolChip({
    ok: false,
    label: 'browser_click failed: locator.click: Timeout 8000ms exceeded. Call log: \u001b[2m - <div id="onboarding"></div> intercepts pointer events\u001b[22m',
  });
  assert.equal(overlayChip.label, 'Click blocked — covered by another popup or overlay');

  const normalOk = browserErrors.formatToolChip({ ok: true, label: 'Logged touch · Email → Acme', detail: 'Acme' });
  assert.deepEqual(normalOk, { ok: true, label: 'Logged touch · Email → Acme', detail: 'Acme' });

  const newCleanBrowserFail = browserErrors.formatToolChip({
    ok: false,
    label: 'Click timed out (8s) — control is hidden or not clickable yet',
    detail: 'Click timed out (8s) — control #6. Inspect the page again, or try clicking the visible text of that control.',
  });
  assert.match(newCleanBrowserFail.hint, /Inspect the page again/i);
});

test('executeTool formats browser_click failures cleanly and validates bad indices before calling browser service', async () => {
  globalThis.browserThrow = rawCarrdError;
  const failed = await aiToolsMod.executeTool('browser_click', { index: 6 }, { controlEnabled: true });
  assert.equal(failed.ok, false);
  assert.equal(failed.label, 'Click timed out (8s) — control is hidden or not clickable yet');
  assert.doesNotMatch(`${failed.label} ${failed.detail}`, /\[2m|\[22m|Call log:|locator\.click|\uFFFD/);
  assert.match(failed.detail, /control #6/);

  globalThis.browserActions.length = 0;
  globalThis.browserThrow = null;
  const badIndex = await aiToolsMod.executeTool('browser_click', { index: -1 }, { controlEnabled: true });
  assert.equal(badIndex.ok, false);
  assert.equal(globalThis.browserActions.length, 0);

  const okClick = await aiToolsMod.executeTool('browser_click', { index: 0 }, { controlEnabled: true });
  assert.equal(okClick.ok, true);
  assert.equal(okClick.label, 'Clicked control in hosted browser');
});

test('RenderMd renders <br> cleanly in tables and paragraphs, formats bulleted cells, handles escaped pipes, and blocks XSS', () => {
  const carrdMd = [
    'The panel shows the usual Carrd text-element settings:',
    '',
    '| Section | Options shown |',
    '|---|---|',
    '| Content | • Text (editable)—the heading text itself<br>• Link (optional URL) |',
    '| Typography | • Font family selector<br>• Font weight / style<br>• Font size (slider / numeric)<br>• Text alignment (left / center / right) |',
    '| Spacing | Padding (top, right)<br>Margin (top, right) |',
    '| Pipe | Left \\| Right |',
  ].join('\n');
  const html = renderToStaticMarkup(React.createElement(renderMdMod.RenderMd, { text: carrdMd }));
  assert.doesNotMatch(html, /&lt;br\s*\/?&gt;/i);
  assert.match(html, /ai-table-wrap/);
  assert.match(html, /ai-cell-list/);
  assert.match(html, /Typography/);
  assert.match(html, /<br\/>/);
  assert.match(html, /Left \| Right/);

  const inlineCodeHtml = renderToStaticMarkup(React.createElement(renderMdMod.RenderMd, {
    text: 'Keep `<br>&amp;` literal in code',
  }));
  assert.match(inlineCodeHtml, /<code[^>]*>&lt;br&gt;&amp;amp;<\/code>/);

  const xssHtml = renderToStaticMarkup(React.createElement(renderMdMod.RenderMd, {
    text: '# Title\nSafe &amp; sound<br><script>alert(1)</script><img src=x onerror=alert(1)>',
  }));
  assert.doesNotMatch(xssHtml, /<script>|<img/);
  assert.match(xssHtml, /Safe &amp; sound<br\/>/);
  assert.match(xssHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(xssHtml, /<h4[^>]*>Title<\/h4>/);
});

test('speakable turns <br> tags into pauses instead of speaking "br"', () => {
  const spoken = speakableMod.speakable('| Row | One<br>Two |');
  assert.doesNotMatch(spoken, /\bbr\b/i);
  assert.match(spoken, /One, Two/);
});

test('extractGroqErrorDetails strips ANSI codes and handles invalid_model error codes cleanly', () => {
  const details = groqMod.extractGroqErrorDetails({
    error: { message: 'Failed \u001b[2mnow\u001b[22m', code: 'invalid_model' },
  });
  assert.equal(details.message, 'Failed now');
  assert.equal(details.code, 'invalid_model');
});
