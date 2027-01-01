// Offline tests for the browser approval retry: the real aiTools retry logic with a scripted browser service.
// The scripted service stands in for the server. It returns the approval responses the server would return.
// These are mocked tests. They do not contact the hosted browser, Groq, or Supabase.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const reactUrl = new URL('../node_modules/react/index.js', import.meta.url).href;
const jsxRuntimeUrl = new URL('../node_modules/react/jsx-runtime.js', import.meta.url).href;

async function loadModule(entry, plugins = []) {
  const { outputFiles } = await build({
    absWorkingDir: root,
    stdin: { contents: entry, resolveDir: root, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', write: false, jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    define: { 'import.meta.env': JSON.stringify({}) },
    plugins,
  });
  const code = outputFiles[0].text
    .replace(/from\s*"react"/g, `from "${reactUrl}"`)
    .replace(/from\s*"react\/jsx-runtime"/g, `from "${jsxRuntimeUrl}"`);
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
});

const toolMocks = {
  '../store/useStore': 'export const useStore = { getState: () => ({ selectedDay: 1, settings: { scenario: "A", clearance: false }, completion: {}, evidence: [], rituals: [], touches: [], money: [], guides: {} }), setState: () => {}, subscribe: () => () => {} };',
  './db': 'export const db = {}; export const enqueue = async () => {}; export const newId = () => "id";',
  './fileQueue': 'export function saveEvidence() { throw new Error("unexpected"); }',
  './browserService': 'export const browserContextSnapshot = async () => ({ status: "ok", url: "", title: "", activeDialog: null, tabs: [], tabCount: 1 }); export const runActiveBrowserAction = async (action) => { globalThis.browserEvents.push({ call: action }); const next = globalThis.browserQueue.shift(); if (!next) throw new Error("unscripted browser call"); return next; };',
};
const toolPlugin = {
  name: 'tool-mocks',
  setup(builder) {
    builder.onResolve({ filter: /^(\.\.\/store\/useStore|\.\/(db|fileQueue|browserService))$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: toolMocks[path] }));
  },
};
const toolsMod = await loadModule(
  "export { executeTool } from './src/lib/aiTools'; export { saveAiPrefs, DEFAULT_AI_PREFS } from './src/lib/aiPrefs';",
  [toolPlugin],
);

const page = { url: 'https://example.test/', title: 'Example', text: '', elements: [], activeDialog: null };
const needs = (token, extra = {}) => ({ needsApproval: true, approvalLabel: 'Publish', reason: 'Thiã wants to use a control that may make a consequential change.', ...(token === undefined ? {} : { approvalToken: token }), ...extra });

beforeEach(() => {
  storage.clear();
  globalThis.browserEvents = [];
  globalThis.browserQueue = [];
  toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
});

const calls = () => globalThis.browserEvents.filter((e) => e.call).map((e) => e.call);

test('the approved retry carries only the server token, never the old approved flag or the label', async () => {
  globalThis.browserQueue = [needs('tok-1'), { page }];
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, askBrowserApproval: async () => 'once',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls(), [{ action: 'click', index: 2 }, { action: 'click', index: 2, approvalToken: 'tok-1' }]);
  for (const sent of calls()) {
    assert.equal('approved' in sent, false);
    assert.equal('expectLabel' in sent, false);
  }
});

test('a refused retry is not treated as approved and records no always-allow', async () => {
  globalThis.browserQueue = [needs('tok-1'), needs('tok-2')];
  let recorded = 0;
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, askBrowserApproval: async () => 'always', onBrowserAlwaysAllow: () => { recorded += 1; },
  });
  assert.equal(result.ok, false);
  assert.equal(recorded, 0);
});

test('always allow is recorded only after the approved action succeeds', async () => {
  globalThis.browserQueue = [needs('tok-1'), { page }];
  const order = [];
  globalThis.browserEvents = new Proxy([], {
    get(target, prop) { return prop === 'push' ? (event) => { order.push(event.call ? 'call' : 'x'); target.push(event); return target.length; } : Reflect.get(target, prop); },
  });
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true,
    askBrowserApproval: async () => 'always',
    onBrowserAlwaysAllow: () => order.push('always'),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(order, ['call', 'call', 'always'], 'the record happens after the approved retry');
});

test('with always allow on, no question is asked, but the server token is still required and used', async () => {
  globalThis.browserQueue = [needs('tok-1'), { page }];
  let asked = 0;
  let recorded = 0;
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, browserAlwaysAllowed: true,
    askBrowserApproval: async () => { asked += 1; return 'once'; },
    onBrowserAlwaysAllow: () => { recorded += 1; },
  });
  assert.equal(result.ok, true);
  assert.equal(asked, 0, 'no question is shown');
  assert.equal(calls()[1].approvalToken, 'tok-1');
  assert.equal(recorded, 0, 'the setting is not re-recorded');
});

test('without a server token the client never retries', async () => {
  globalThis.browserQueue = [needs(undefined)];
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, browserAlwaysAllowed: true,
  });
  assert.equal(result.ok, false);
  assert.equal(calls().length, 1);
});

test('the manual choice does not retry and sends no token', async () => {
  globalThis.browserQueue = [needs('tok-1')];
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, askBrowserApproval: async () => 'manual',
  });
  assert.equal(result.ok, false);
  assert.equal(calls().length, 1);
  assert.match(result.detail, /Do not retry/);
});

test('each approval uses the token issued for that call; tokens are never reused across actions', async () => {
  globalThis.browserQueue = [needs('tok-A'), { page }, needs('tok-B'), { page }];
  const ctx = () => ({ controlEnabled: true, askBrowserApproval: async () => 'once' });
  assert.equal((await toolsMod.executeTool('browser_click', { index: 2 }, ctx())).ok, true);
  assert.equal((await toolsMod.executeTool('browser_click', { index: 2 }, ctx())).ok, true);
  const sent = calls();
  assert.equal(sent[1].approvalToken, 'tok-A');
  assert.equal(sent[3].approvalToken, 'tok-B');
});

test('typed text and the chosen option are retried unchanged, with the token for that call', async () => {
  globalThis.browserQueue = [needs('tok-t'), { page }];
  await toolsMod.executeTool('browser_type', { index: 3, text: 'hello@example.test' }, {
    controlEnabled: true, askBrowserApproval: async () => 'once',
  });
  assert.deepEqual(calls()[1], { action: 'type', index: 3, text: 'hello@example.test', approvalToken: 'tok-t' });

  globalThis.browserEvents = [];
  globalThis.browserQueue = [needs('tok-s'), { page }];
  await toolsMod.executeTool('browser_select_option', { index: 4, option: 'Delete account' }, {
    controlEnabled: true, askBrowserApproval: async () => 'once',
  });
  assert.deepEqual(calls()[1], { action: 'select_option', index: 4, option: 'Delete account', approvalToken: 'tok-s' });
});

test('no tool result, detail, or label ever contains an approval token', async () => {
  globalThis.browserQueue = [needs('tok-secret-1'), { page }];
  const approved = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, askBrowserApproval: async () => 'once',
  });
  globalThis.browserQueue = [needs('tok-secret-2'), needs('tok-secret-3')];
  const refused = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true, askBrowserApproval: async () => 'once',
  });
  for (const result of [approved, refused]) {
    const text = JSON.stringify(result);
    assert.equal(text.includes('tok-secret'), false);
  }
});

test('a point click the server marks human-only is never offered approval or retried', async () => {
  globalThis.browserQueue = [{ needsHuman: true, reason: 'This field may contain sensitive information. Enter it yourself in the live browser.' }];
  let asked = 0;
  const result = await toolsMod.executeTool('browser_click_at', { x: 10, y: 20 }, {
    controlEnabled: true, pointClicksAllowed: true,
    askBrowserApproval: async () => { asked += 1; return 'once'; },
  });
  assert.equal(result.ok, false);
  assert.equal(asked, 0, 'no approval question for a password or file field');
  assert.equal(calls().length, 1, 'no retry');
  assert.match(result.detail, /Enter it yourself/);
});
