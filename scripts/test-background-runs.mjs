// Offline tests for the new browser actions, follow-up intent, and the background reply runner.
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

// ── real aiTools with only the device-bound modules replaced ─────────────
const toolMocks = {
  '../store/useStore': 'export const useStore = { getState: () => ({ selectedDay: 1, settings: { scenario: "A", clearance: false }, completion: {}, evidence: [], rituals: [], touches: [], money: [], guides: {} }), setState: () => {} };',
  './db': 'export const db = {}; export const enqueue = async () => {}; export const newId = () => "id";',
  './fileQueue': 'export function saveEvidence() { throw new Error("unexpected"); }',
  './browserService': 'export const browserContextSnapshot = async () => globalThis.browserSnapshot ?? ({ status: "ok", url: "", title: "", activeDialog: null, tabs: [], tabCount: 1, tabsKnown: true }); export const runActiveBrowserAction = async (action) => { globalThis.browserActions.push(action); if (globalThis.browserNeedsHuman) return { needsHuman: true, reason: globalThis.browserNeedsHuman }; return globalThis.browserResult; };',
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

beforeEach(() => {
  storage.clear();
  globalThis.browserActions = [];
  globalThis.browserNeedsHuman = null;
  globalThis.browserResult = { page: { url: 'https://example.test/', title: 'Example', text: '', elements: [], activeDialog: null } };
  toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
});

test('browser action tools send the new actions with validated arguments', async () => {
  const ctx = { controlEnabled: true };
  const clickText = await toolsMod.executeTool('browser_click_text', { text: 'David Achimugu' }, ctx);
  assert.equal(clickText.ok, true);
  assert.equal(clickText.label, 'Clicked “David Achimugu”');
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'click_text', text: 'David Achimugu' });

  globalThis.browserResult = { page: { url: 'https://example.test/', title: 'Example', text: '', elements: [], activeDialog: 'Useful Instructions' } };
  const dialog = await toolsMod.executeTool('browser_wait', { ms: 1500 }, ctx);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'wait', ms: 1500 });
  assert.match(dialog.detail, /"activeDialog":"Useful Instructions"/);

  assert.equal((await toolsMod.executeTool('browser_press_key', { key: 'Escape' }, ctx)).ok, true);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'press_key', key: 'Escape' });
  const countBefore = globalThis.browserActions.length;
  assert.equal((await toolsMod.executeTool('browser_press_key', { key: 'F12' }, ctx)).ok, false);
  assert.equal((await toolsMod.executeTool('browser_scroll', { direction: 'sideways' }, ctx)).ok, false);
  assert.equal(globalThis.browserActions.length, countBefore);

  await toolsMod.executeTool('browser_scroll', { direction: 'down', amount: 400 }, ctx);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'scroll', direction: 'down', amount: 400 });
  await toolsMod.executeTool('browser_select_option', { index: 2, option: 'Monthly' }, ctx);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'select_option', index: 2, option: 'Monthly' });
  await toolsMod.executeTool('browser_go_back', {}, ctx);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'go_back' });
  assert.equal((await toolsMod.executeTool('browser_click_text', { text: '  ' }, ctx)).ok, false);
});

test('a step that needs the person is reported as such and never silently run', async () => {
  globalThis.browserNeedsHuman = 'Finish this in the live view.';
  const blocked = await toolsMod.executeTool('browser_click_text', { text: 'Place order' }, { controlEnabled: true });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.label, 'Needs your action in the live browser');
  assert.equal(blocked.detail, 'Finish this in the live view.');
});

test('browser actions stay off when AI control is disabled', async () => {
  const off = await toolsMod.executeTool('browser_wait', { ms: 1000 }, { controlEnabled: false });
  assert.equal(off.ok, false);
  assert.match(off.label, /App control is off/);
  assert.equal(globalThis.browserActions.length, 0);
});

// ── background runner, with model, tools, and persistence doubles ───────
const runnerMocks = {
  '../store/useStore': 'export const useStore = { getState: () => globalThis.testStore };',
  './researchService': `export const defaultResearchApi = {
    status: async () => (globalThis.mockResearch?.status ? globalThis.mockResearch.status() : { available: false, reason: 'not_signed_in' }),
    search: async (query) => (globalThis.mockResearch?.search ? globalThis.mockResearch.search(query) : []),
    read: async (urls) => (globalThis.mockResearch?.read ? globalThis.mockResearch.read(urls) : []),
  };`,
  './groq': `export const GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';
    export const BROWSER_SEARCH_TOOL = { type: 'browser_search' };
    export class GroqError extends Error { constructor(m, o = {}) { super(m); this.kind = o.kind; this.retryAfterSec = o.retryAfterSec; } }
    export const isGroqAuthError = () => false;
    export const hasImage = (messages) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));
    export const modelForGroq = (messages) => (hasImage(messages) ? GROQ_VISION_MODEL : 'text');
    export const toolsForGroq = (messages, tools) => (modelForGroq(messages) === GROQ_VISION_MODEL ? tools.filter((tool) => tool.type === 'function' || tool.type === 'mcp') : tools);
    export const groqChat = (...args) => globalThis.mockGroq.chat(...args);
    export const groqStream = (...args) => globalThis.mockGroq.stream(...args);`,
  './aiTools': `export const READ_TOOLS = [{ type: 'function', function: { name: 'read_app' } }];
    export const BROWSER_READ_TOOLS = [{ type: 'function', function: { name: 'browser_inspect' } }, { type: 'function', function: { name: 'browser_screenshot' } }];
    export const BROWSER_ACTION_TOOLS = [{ type: 'function', function: { name: 'browser_click_text' } }, { type: 'function', function: { name: 'browser_wait' } }];
    export const BROWSER_PLAN_TOOLS = [];
    export const APP_TOOLS = [{ type: 'function', function: { name: 'update_touch' } }, { type: 'function', function: { name: 'save_guide' } }, { type: 'function', function: { name: 'delete_guide' } }];
    export const requiresApproval = (name, args) => name === 'delete_guide' || (name === 'save_guide' && !args?.taskId);
    export const prepareApproval = (name, args, chatId) => { globalThis.prepareCalls.push(name); return { id: 'plan-1', chatId, summary: 'Save guide', steps: [], createdAt: 1, operation: { name, args } }; };
    export const executeTool = (...args) => globalThis.mockGroq.tool(...args);
    export const explainGuideDeleteRefusal = () => null;`,
  './aiPrompt': `export const CLASSIFIER_PROMPT = 'classify';
    export const buildSystemPrompt = (opts) => { globalThis.promptCalls.push(opts); return 'system'; };`,
  './browserService': `export const browserContextSnapshot = async () => globalThis.browserSnapshot ?? ({ status: 'ok', url: '', title: '', activeDialog: null, tabs: [], tabCount: 1, tabsKnown: true }); export const activeBrowserSessionId = async () => globalThis.browserSession;
    export const lastBrowserPageUrl = () => null;
    export const runActiveBrowserAction = async () => ({});`,
  './speech': 'export async function speak() { return true; } export async function stopSpeaking() {}',
  './memoryService': `export async function resolveMemoryScope() {
    if (globalThis.mockMemoryUnavailable) throw new Error('Memory is unavailable right now because your sign-in could not be checked.');
    return globalThis.mockMemoryScope ?? 'device';
  }
  export async function updateTaskMemory() { return 'skipped'; }`,
  './plans': 'export const addPlan = () => true; export const takePlan = () => null;',
  './aiSync': 'export async function pushChat() {} export async function pushChatDelete() {}',
  '@capacitor/core': 'export const Capacitor = { isNativePlatform: () => false };',
};
const runnerPlugin = {
  name: 'runner-mocks',
  setup(builder) {
    builder.onResolve({ filter: /^(\.\.\/store\/useStore|\.\/(groq|aiTools|aiPrompt|browserService|researchService|speech|plans|aiSync|memoryService)|@capacitor\/core)$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: runnerMocks[path] }));
  },
};
const runner = await loadModule(
  "export * from './src/lib/aiRunner'; export * from './src/lib/aiChat';",
  [runnerPlugin],
);

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise((r) => setTimeout(r, 5));
const savedMessages = (chatId) => JSON.parse(localStorage.getItem('sc.ai.chats.v2')).chats.find((c) => c.id === chatId).messages;
const userMsg = (id, text) => ({ id, role: 'user', text, ts: 100 });
function seedChats(chats) {
  localStorage.setItem('sc.ai.chats.v2', JSON.stringify({ chats: chats.map(([id, title, messages]) => ({ id, title, createdAt: 1, updatedAt: 1, messages })), activeId: chats[0][0] }));
}
const hasText = (messages, text) => messages.some((m) => JSON.stringify(m).includes(text));

function installDoubles() {
  globalThis.testStore = { toast: (text, undo, action) => globalThis.toasts.push({ text, action }) };
  globalThis.toasts = [];
  globalThis.promptCalls = [];
  globalThis.browserSession = null;
  globalThis.browserSnapshot = undefined;
  globalThis.mockGroq = {
    chat: async () => '{"mode":"answer"}',
    stream: async () => ({ text: 'Reply', toolCalls: [], webSearchSkipped: false }),
    tool: async (name, args, ctx) => { globalThis.toolCalls.push({ name, args, ctx }); return { label: 'ok', ok: true, detail: '' }; },
  };
  globalThis.toolCalls = [];
  globalThis.prepareCalls = [];
}

beforeEach(installDoubles);

test('a reply keeps running and saves into its own chat without any screen watching it', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Money', [user]]]);
  const gate = deferred();
  mockGroq.stream = async () => { await gate.promise; return { text: 'You earned $90.', toolCalls: [], webSearchSkipped: false }; };
  const seen = [];
  const off = runner.subscribeRuns(() => seen.push(runner.getRunsSnapshot().length));
  const pending = runner.startAiRun({ chatId: 'c1', chatTitle: 'Money', history: [user] });
  assert.equal(runner.isChatRunning('c1'), true);
  assert.equal(runner.getRunsSnapshot()[0].chatId, 'c1');
  gate.resolve();
  const outcome = await pending;
  off();
  assert.equal(outcome.status, 'done');
  assert.equal(runner.isChatRunning('c1'), false);
  assert.equal(savedMessages('c1').at(-1).text, 'You earned $90.');
  assert.ok(seen.includes(1));
  assert.ok(toasts.some((t) => /Money/.test(t.text) && t.action?.label === 'Open'));
});

test('one chat drives the hosted browser; another chat keeps answering without browser tools', async () => {
  globalThis.browserSession = 'session-1';
  const a = userMsg('ua', 'Open the pricing page');
  const b = userMsg('ub', 'What is my net income concept?');
  seedChats([['ca', 'Site', [a]], ['cb', 'Question', [b]]]);
  const gateA = deferred();
  mockGroq.chat = async (messages) => (hasText(messages, 'Open the pricing page') ? '{"mode":"action"}' : '{"mode":"answer"}');
  mockGroq.stream = async (messages) => {
    if (hasText(messages, 'Open the pricing page')) { await gateA.promise; return { text: 'DONE. Pricing page is open.', toolCalls: [], webSearchSkipped: false }; }
    return { text: 'Net income is what remains after costs.', toolCalls: [], webSearchSkipped: false };
  };
  const first = runner.startAiRun({ chatId: 'ca', chatTitle: 'Site', history: [a] });
  await tick();
  assert.equal(runner.browserOwnerChatId(), 'ca');
  const second = runner.startAiRun({ chatId: 'cb', chatTitle: 'Question', history: [b] });
  const secondOutcome = await second;
  assert.equal(secondOutcome.status, 'done');
  const lastPrompt = promptCalls.at(-1);
  assert.equal(lastPrompt.browserAvailable, false);
  assert.equal(lastPrompt.browserActionsAvailable, false);
  assert.equal(runner.browserOwnerChatId(), 'ca');
  gateA.resolve();
  assert.equal((await first).status, 'done');
  assert.equal(runner.browserOwnerChatId(), null);
});

test('Stop ends only that chat and keeps its partial reply as stopped', async () => {
  const user = userMsg('u1', 'Write a long answer');
  seedChats([['c1', 'Long', [user]], ['c2', 'Other', []]]);
  mockGroq.stream = (_messages, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const pending = runner.startAiRun({ chatId: 'c1', chatTitle: 'Long', history: [user] });
  await tick();
  const other = runner.startAiRun({ chatId: 'c2', chatTitle: 'Other', history: [userMsg('u2', 'Hi')] });
  runner.stopRun('c1');
  assert.equal((await pending).status, 'stopped');
  assert.equal(runner.isChatRunning('c1'), false);
  assert.equal(runner.isChatRunning('c2'), true);
  runner.stopRun('c2');
  await other;
});

test('a browser step that fails twice stops with a plain reason and never guesses pixel clicks', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Open David Achimugu');
  seedChats([['c1', 'Carrd', [user]]]);
  mockGroq.chat = async () => '{"mode":"action"}';
  let rounds = 0;
  const steps = [];
  mockGroq.stream = async () => {
    rounds++;
    return {
      text: '',
      toolCalls: [{ id: `t${rounds}`, type: 'function', function: { name: 'browser_click_text', arguments: '{"text":"David Achimugu"}' } }],
      webSearchSkipped: false,
    };
  };
  mockGroq.tool = async () => {
    steps.push(runner.getRunsSnapshot()[0]?.step);
    return { label: 'Click timed out (8s) — control is hidden or not clickable yet', ok: false, detail: 'Inspect the page again.' };
  };
  const outcome = await runner.startAiRun({ chatId: 'c1', chatTitle: 'Carrd', history: [user] });
  assert.equal(rounds, 2);
  assert.match(steps[0], /Clicking "David Achimugu"/);
  assert.equal(outcome.status, 'done');
  const last = savedMessages('c1').at(-1).text;
  assert.match(last, /tried ".*" twice and it did not work/);
  assert.match(last, /I stopped here/);
});

test('pixel clicks need the user to ask for a cursor, right click, or double click', async () => {
  const blocked = await toolsMod.executeTool('browser_click_at', { x: 10, y: 20 }, { controlEnabled: true, pointClicksAllowed: false });
  assert.equal(blocked.ok, false);
  assert.match(blocked.detail, /Pixel clicks are only for/);
  const right = await toolsMod.executeTool('browser_click_at', { x: 10, y: 20, button: 'right' }, { controlEnabled: true, pointClicksAllowed: false });
  assert.equal(right.ok, false);
  const allowed = await toolsMod.executeTool('browser_click_at', { x: 10, y: 20 }, { controlEnabled: true, pointClicksAllowed: true });
  assert.notEqual(allowed.detail?.match(/Pixel clicks are only for/), true);
});

test('a reply that asks the user a question is not nudged; a plain statement still is', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Open the pricing page');
  seedChats([['c1', 'Site', [user]]]);
  mockGroq.chat = async () => '{"mode":"action"}';
  let rounds = 0;
  mockGroq.stream = async () => { rounds++; return { text: 'Which page should I open?', toolCalls: [], webSearchSkipped: false }; };
  const asked = await runner.startAiRun({ chatId: 'c1', chatTitle: 'Site', history: [user] });
  assert.equal(rounds, 1);
  assert.equal(asked.status, 'done');
  assert.equal(savedMessages('c1').at(-1).text, 'Which page should I open?');

  rounds = 0;
  mockGroq.stream = async () => { rounds++; return { text: 'Still working on it.', toolCalls: [], webSearchSkipped: false }; };
  await runner.startAiRun({ chatId: 'c1', chatTitle: 'Site', history: [user] });
  assert.equal(rounds, 5, 'one reply plus the four nudges');
});

test('two "Do it myself" answers end the task with a plain reason', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Click Save');
  seedChats([['c1', 'Carrd', [user]]]);
  mockGroq.chat = async () => '{"mode":"action"}';
  let rounds = 0;
  mockGroq.stream = async () => {
    rounds++;
    if (rounds > 4) return { text: 'should not reach', toolCalls: [], webSearchSkipped: false };
    return { text: '', toolCalls: [{ id: `t${rounds}`, type: 'function', function: { name: 'browser_click_text', arguments: `{"text":"Save ${rounds}"}` } }], webSearchSkipped: false };
  };
  mockGroq.tool = async () => ({ label: 'Needs your action in the live browser', ok: false, detail: 'The user chose to do this step themselves in the live view. Do not retry it. Tell them what is left to do.' });
  const outcome = await runner.startAiRun({ chatId: 'c1', chatTitle: 'Carrd', history: [user] });
  assert.equal(rounds, 2);
  assert.equal(outcome.status, 'needs-you');
  const last = savedMessages('c1').at(-1);
  assert.match(last.text, /You chose to do this step yourself, so I stopped here/);
  assert.notEqual(last.error, true);
});

test('AI control left off ends as a plain reply, not an error, and nothing runs', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Open the pricing page');
  seedChats([['c1', 'Site', [user]]]);
  toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: false });
  mockGroq.chat = async () => '{"mode":"action"}';
  let streamed = 0;
  mockGroq.stream = async () => { streamed++; return { text: 'DONE', toolCalls: [], webSearchSkipped: false }; };
  try {
    const outcome = runner.startAiRun({ chatId: 'c1', chatTitle: 'Site', history: [user] });
    await tick();
    runner.answerBrowserApproval('c1', 'manual');
    const result = await outcome;
    assert.equal(streamed, 0);
    assert.notEqual(result.status, 'failed');
    const last = savedMessages('c1').at(-1);
    assert.match(last.text, /AI control stayed off/);
    assert.notEqual(last.error, true);
  } finally {
    toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
  }
});

const loadAiPrefsForTest = () => JSON.parse(localStorage.getItem('sc.ai.prefs') ?? '{}');
test('"Turn on and continue" turns AI control on and carries on with the task', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Open the pricing page');
  seedChats([['c1', 'Site', [user]]]);
  toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: false });
  mockGroq.chat = async () => '{"mode":"action"}';
  let streamed = 0;
  mockGroq.stream = async () => { streamed++; return { text: 'DONE. The pricing page is open.', toolCalls: [], webSearchSkipped: false }; };
  try {
    const outcome = runner.startAiRun({ chatId: 'c1', chatTitle: 'Site', history: [user] });
    await tick();
    runner.answerBrowserApproval('c1', 'once');
    assert.equal((await outcome).status, 'done');
    assert.equal(streamed, 1);
    assert.equal(loadAiPrefsForTest().controlEnabled, true);
    assert.equal(promptCalls.at(-1).browserActionsAvailable, true, 'browser actions are on for the run that was just turned on');
    assert.match(savedMessages('c1').at(-1).text, /The pricing page is open/);
  } finally {
    toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
  }
});

test('an approved click retries with the server token, so a control that moved is not clicked', async () => {
  // Rewritten for the token protocol: the client no longer repeats approved:true or a label.
  globalThis.browserResult = { needsApproval: true, approvalToken: 'tok-1', approvalLabel: 'Publish', reason: 'Thiã wants to use a control that may make a consequential change.' };
  const asked = [];
  const result = await toolsMod.executeTool('browser_click', { index: 2 }, {
    controlEnabled: true,
    askBrowserApproval: async (label) => { asked.push(label); return 'once'; },
  });
  assert.deepEqual(asked, ['Publish']);
  const sent = globalThis.browserActions.at(-1);
  assert.equal(sent.approvalToken, 'tok-1');
  assert.equal('approved' in sent, false);
  assert.equal('expectLabel' in sent, false);
  assert.equal(result.ok, false, 'the server still answers needsApproval for a moved control');
  globalThis.browserResult = { page: { url: 'https://example.test/', title: 'Example', text: '', elements: [], activeDialog: null } };
});

test('a question waiting in a chat you are not viewing is announced with an Open action', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Open the pricing page');
  seedChats([['c1', 'Site', [user]]]);
  toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: false });
  mockGroq.chat = async () => '{"mode":"action"}';
  mockGroq.stream = async () => ({ text: 'DONE', toolCalls: [], webSearchSkipped: false });
  globalThis.toasts = [];
  try {
    const outcome = runner.startAiRun({ chatId: 'c1', chatTitle: 'Site', history: [user] });
    await tick();
    const told = toasts.find((t) => /needs your answer in “Site”/.test(t.text));
    assert.ok(told, 'a toast names the chat');
    assert.equal(told.action?.label, 'Open');
    runner.answerBrowserApproval('c1', 'manual');
    await outcome;
  } finally {
    toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
  }
});

test('Stop pressed before the AI control question does not leave the run waiting', async () => {
  globalThis.browserSession = 'session-1';
  const user = userMsg('u1', 'Open the pricing page');
  seedChats([['c1', 'Site', [user]]]);
  toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: false });
  mockGroq.chat = async () => '{"mode":"action"}';
  mockGroq.stream = async () => ({ text: 'DONE', toolCalls: [], webSearchSkipped: false });
  try {
    const outcome = runner.startAiRun({ chatId: 'c1', chatTitle: 'Site', history: [user] });
    runner.stopRun('c1');
    const finished = await Promise.race([outcome, new Promise((resolve) => setTimeout(() => resolve('HUNG'), 2000))]);
    assert.notEqual(finished, 'HUNG');
  } finally {
    toolsMod.saveAiPrefs({ ...toolsMod.DEFAULT_AI_PREFS, controlEnabled: true });
  }
});

test('short browser follow-ups continue a task only with an open, trusted browser and recent browser context', () => {
  const ready = { browserOpen: true, siteTrusted: true, controlEnabled: true, recentBrowserContext: true };
  assert.equal(runner.isBrowserFollowUpIntent('scroll down', ready), true);
  assert.equal(runner.isBrowserFollowUpIntent('yes, do it', ready), true);
  assert.equal(runner.isBrowserFollowUpIntent('press Escape', ready), true);
  assert.equal(runner.isBrowserFollowUpIntent('scroll down', { ...ready, siteTrusted: false }), false);
  assert.equal(runner.isBrowserFollowUpIntent('scroll down', { ...ready, recentBrowserContext: false }), false);
  assert.equal(runner.isBrowserFollowUpIntent('scroll down', { ...ready, controlEnabled: false }), false);
  assert.equal(runner.isBrowserFollowUpIntent('How much did I earn?', ready), false);
  assert.equal(runner.hasRecentBrowserContext([{ id: 'a', role: 'assistant', text: '', ts: 1, chips: [{ label: 'Clicked “David Achimugu” in hosted browser', ok: true }] }]), true);
  assert.equal(runner.hasRecentBrowserContext([{ id: 'b', role: 'user', text: 'hi', ts: 1 }]), false);
});

test('each browser tool runs its own action: clicks do not fall into screenshots, and screenshots return an image', async () => {
  const ctx = { controlEnabled: true };
  globalThis.browserResult = { page: { url: 'https://example.test/', title: 'Example', text: '', elements: [], activeDialog: null } };
  // Plain click and inspect keep their own actions.
  await toolsMod.executeTool('browser_click', { index: 0 }, ctx);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'click', index: 0 });
  await toolsMod.executeTool('browser_inspect', {}, ctx);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'inspect' });

  // Screenshot returns an image for the model and sends only the screenshot action.
  globalThis.browserResult = {
    page: { url: 'https://example.test/', title: 'Example', text: '', elements: [], activeDialog: null },
    screenshot: { mime: 'image/jpeg', base64: 'AAAA', width: 1280, height: 800 },
  };
  const shot = await toolsMod.executeTool('browser_screenshot', {}, ctx);
  assert.equal(shot.ok, true);
  assert.equal(shot.image, 'data:image/jpeg;base64,AAAA');
  assert.match(shot.detail, /0 to 1279 across and 0 to 799 down/);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'screenshot' });

  // Click at a point: left by default, right and double when asked, and bad input is never sent.
  const before = globalThis.browserActions.length;
  const asked = { ...ctx, pointClicksAllowed: true };
  assert.equal((await toolsMod.executeTool('browser_click_at', { x: 640, y: 400 }, asked)).ok, true);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'click_at', x: 640, y: 400, button: 'left' });
  await toolsMod.executeTool('browser_click_at', { x: 10, y: 20, button: 'right' }, asked);
  assert.deepEqual(globalThis.browserActions.at(-1), { action: 'click_at', x: 10, y: 20, button: 'right' });
  assert.equal((await toolsMod.executeTool('browser_click_at', { x: 1.5, y: 2 }, ctx)).ok, false);
  assert.equal((await toolsMod.executeTool('browser_click_at', { x: 1, y: 2, button: 'middle' }, ctx)).ok, false);
  assert.equal(globalThis.browserActions.length, before + 2);
});

// ── write-tool gating: classifier, kill switch, retries, and explanations ─
const WRITE_TOOLS = ['update_touch', 'save_guide', 'delete_guide'];
const offeredNames = (opts) => (opts?.tools ?? []).map((t) => t.function?.name ?? t.type);
const offersWrites = (opts) => WRITE_TOOLS.some((name) => offeredNames(opts).includes(name));
const setControl = (on) => localStorage.setItem('sc.ai.prefs', JSON.stringify({ controlEnabled: on }));
const say = (text) => ({ text, toolCalls: [], webSearchSkipped: false });
const call = (name, args = {}, id = 't1') => ({ text: '', toolCalls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }], webSearchSkipped: false });
const toolResults = (messages) => messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content).result);

/** Each model round returns the next entry; a function runs first and may change the world. */
function streamRounds(...rounds) {
  const seen = [];
  mockGroq.stream = async (messages, options) => {
    seen.push({ messages: [...messages], options });
    const round = rounds[Math.min(seen.length - 1, rounds.length - 1)];
    return typeof round === 'function' ? round() : round;
  };
  return seen;
}
/** The classifier either returns this raw text or throws this error. Counts its calls. */
function classifierReply(reply) {
  const counter = { calls: 0 };
  mockGroq.chat = async () => {
    counter.calls += 1;
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return counter;
}
const runOnce = (user, chatId = 'c1') => runner.startAiRun({ chatId, chatTitle: 'Chat', history: [user] });
const lastPrompt = () => promptCalls.at(-1);

test('an explicit change request is offered write tools when AI control is on', async () => {
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(say('Done.'));
  assert.equal((await runOnce(user)).status, 'done');
  assert.ok(offeredNames(seen[0].options).includes('update_touch'));
  assert.ok(offeredNames(seen[0].options).includes('save_guide'));
  assert.equal(lastPrompt().writeToolsAvailable, true);
  assert.equal(lastPrompt().writeBlock, null);
});

test('a question is never offered write tools, and nothing is explained as blocked', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('You earned $90.'));
  await runOnce(user);
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, null);
});

test('an unclear request is not an action, and is not reported as a failure', async () => {
  const user = userMsg('u1', 'Change that one');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"unclear"}');
  const seen = streamRounds(say('Which entry do you mean?'));
  await runOnce(user);
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, null);
});

test('a classifier error keeps the reply read-only, says so, and makes one classifier call only', async () => {
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  const classifier = classifierReply(new Error('Groq timed out'));
  const seen = streamRounds(say('I could not check that.'));
  assert.equal((await runOnce(user)).status, 'done');
  assert.equal(classifier.calls, 1);
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, 'classifier_failed');
});

test('malformed classifier replies are never treated as an action', async () => {
  for (const raw of ['{"mode":"action","reason":"x"}', '{"mode":"Action"}', '```json\n{"mode":"action"}\n```', 'Action', '{"mode":"delete"}']) {
    const user = userMsg('u1', 'Delete this job');
    seedChats([['c1', 'Chat', [user]]]);
    classifierReply(raw);
    const seen = streamRounds(say('ok'));
    await runOnce(user);
    assert.equal(offersWrites(seen[0].options), false, raw);
    assert.equal(lastPrompt().writeBlock, 'classifier_malformed', raw);
  }
});

test('an image-only request is not classified and is explained as having no text', async () => {
  const user = userMsg('u1', '');
  seedChats([['c1', 'Chat', [user]]]);
  const classifier = classifierReply('{"mode":"action"}');
  const seen = streamRounds(say('Please send the change as text.'));
  await runOnce(user);
  assert.equal(classifier.calls, 0);
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, 'no_text');
});

test('AI control off in Settings: no write tools, and the reply is told why', async () => {
  setControl(false);
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(say('AI control is off.'));
  await runOnce(user);
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeToolsAvailable, false);
  assert.equal(lastPrompt().writeBlock, 'control_off');
});

test('AI control off is explained before a classifier error', async () => {
  setControl(false);
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply(new Error('boom'));
  streamRounds(say('ok'));
  await runOnce(user);
  assert.equal(lastPrompt().writeBlock, 'control_off');
});

test('a read-only retry never gets write tools, even for a clear action', async () => {
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(say('ok'));
  const outcome = await runner.startAiRun({ chatId: 'c1', chatTitle: 'Chat', history: [user], retry: { history: [user], readOnly: true } });
  assert.equal(outcome.status, 'done');
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, 'retry');
});

test('an ordinary retry also keeps write tools off, and says it is a retry', async () => {
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(say('ok'));
  await runner.startAiRun({ chatId: 'c1', chatTitle: 'Chat', history: [user], retry: { history: [user] } });
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, 'retry');
});

test('turning AI control off during a request refuses the write at the live check, with the tool list fixed per request', async () => {
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(() => { setControl(false); return call('update_touch', { id: 't1', reply: true }); }, say('Stopped.'));
  assert.equal((await runOnce(user)).status, 'done');
  assert.equal(offersWrites(seen[0].options), true, 'the first round was offered writes before the switch changed');
  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].ctx.controlEnabled, false, 'the live check still sees the switch as off');
});

test('turning AI control on during a request does not add write tools to that request', async () => {
  setControl(false);
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]], ['c2', 'Next', [userMsg('u2', 'Mark the outreach to Ada as replied')]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(() => { setControl(true); return say('Turn it on and ask again.'); });
  await runOnce(user, 'c1');
  assert.equal(offersWrites(seen[0].options), false);
  assert.equal(lastPrompt().writeBlock, 'control_off');
  const second = streamRounds(say('ok'));
  await runner.startAiRun({ chatId: 'c2', chatTitle: 'Next', history: [userMsg('u2', 'Mark the outreach to Ada as replied')] });
  assert.equal(offersWrites(second[0].options), true, 'the next request uses the new setting');
});

test('a change needing approval is not prepared if AI control went off during the request', async () => {
  const user = userMsg('u1', 'Save a new guide for day 4');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  streamRounds(() => { setControl(false); return call('save_guide', { raw: 'New guide' }); }, say('unused'));
  await runOnce(user);
  assert.deepEqual(prepareCalls, []);
  assert.match(savedMessages('c1').at(-1).text, /AI control is off in Settings, so I did not prepare that change/);
});

test('with AI control on, a change needing approval is prepared for review and never executed directly', async () => {
  const user = userMsg('u1', 'Save a new guide for day 4');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  streamRounds(call('save_guide', { raw: 'New guide' }), say('unused'));
  await runOnce(user);
  assert.deepEqual(prepareCalls, ['save_guide']);
  assert.deepEqual(toolCalls, []);
  assert.match(savedMessages('c1').at(-1).text, /Review this change before approving it/);
});

test('a refused write tells the model why: AI control is off', async () => {
  setControl(false);
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(call('update_touch', { id: 't1', reply: true }), say('ok'));
  await runOnce(user);
  assert.deepEqual(toolResults(seen[1].messages), ['AI control is off in Settings. Nothing was changed.']);
  assert.deepEqual(toolCalls, []);
});

test('a refused write tells the model why: the request type could not be checked', async () => {
  const user = userMsg('u1', 'Mark the outreach to Ada as replied');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply(new Error('boom'));
  const seen = streamRounds(call('update_touch', { id: 't1', reply: true }), say('ok'));
  await runOnce(user);
  assert.deepEqual(toolResults(seen[1].messages), ['App changes are not available for this reply. Nothing was changed.']);
  assert.deepEqual(toolCalls, []);
});

test('a read-only retry cannot delete a guide, even when the request is clear', async () => {
  const user = userMsg('u1', 'Delete the guide for Day 5');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(call('delete_guide', { dayN: 5 }), say('ok'));
  await runner.startAiRun({ chatId: 'c1', chatTitle: 'Chat', history: [user], retry: { history: [user], readOnly: true } });
  assert.equal(offersWrites(seen[0].options), false);
  assert.deepEqual(toolResults(seen[1].messages), ['App changes are not available for this reply. Nothing was changed.']);
  assert.deepEqual(prepareCalls, []);
  assert.deepEqual(toolCalls, []);
});

test('a guide deletion with AI control on is proposed for approval and never run directly', async () => {
  const user = userMsg('u1', 'Delete the guide for Day 5');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  streamRounds(call('delete_guide', { dayN: 5 }), say('unused'));
  await runOnce(user);
  assert.deepEqual(prepareCalls, ['delete_guide']);
  assert.deepEqual(toolCalls, []);
  assert.match(savedMessages('c1').at(-1).text, /Review this change before approving it/);
});

test('a guide deletion is refused while AI control is off', async () => {
  setControl(false);
  const user = userMsg('u1', 'Delete the guide for Day 5');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action"}');
  const seen = streamRounds(call('delete_guide', { dayN: 5 }), say('ok'));
  await runOnce(user);
  assert.deepEqual(toolResults(seen[1].messages), ['AI control is off in Settings. Nothing was changed.']);
  assert.deepEqual(prepareCalls, []);
  assert.deepEqual(toolCalls, []);
});

test('a guide deletion is not offered when the classifier could not confirm the request', async () => {
  const user = userMsg('u1', 'Delete the guide for Day 5');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply(new Error('boom'));
  const seen = streamRounds(call('delete_guide', { dayN: 5 }), say('ok'));
  await runOnce(user);
  assert.equal(offersWrites(seen[0].options), false);
  assert.deepEqual(prepareCalls, []);
});

// Browser state in the reply's system text comes from the live check, so an unreadable session is never called closed.
const systemText = (seen) => seen[0].messages[0].content;

test('an unreadable browser session is reported as unreadable, not as closed', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  globalThis.browserSession = 'session-1';
  globalThis.browserSnapshot = { status: 'unavailable', reason: 'error', message: 'timed out' };
  const seen = streamRounds(say('ok'));
  await runOnce(user);
  assert.equal(lastPrompt().browserSession, 'unreadable');
  assert.equal(lastPrompt().browserAvailable, false);
  assert.match(systemText(seen), /Session: not readable\. The hosted browser could not be read/);
  assert.doesNotMatch(systemText(seen), /Session: open and readable/);
});

test('no browser session is reported as none, with no address invented', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('ok'));
  await runOnce(user);
  assert.equal(lastPrompt().browserSession, 'none');
  assert.match(systemText(seen), /Session: none is open/);
  assert.doesNotMatch(systemText(seen), /Session: open/);
});

test('a session whose tabs were not retrieved is never described as having no other tabs', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  globalThis.browserSession = 'session-1';
  globalThis.browserSnapshot = { status: 'ok', url: 'https://shop.example.test/cart', title: 'Cart', activeDialog: null, tabs: [], tabCount: 0, tabsKnown: false };
  const seen = streamRounds(say('ok'));
  await runOnce(user);
  assert.equal(lastPrompt().browserSession, 'readable');
  assert.match(systemText(seen), /Tabs: not retrieved for this reply/);
  assert.doesNotMatch(systemText(seen), /Tabs: 1 open/);
});

test('a confirmed single tab is stated as confirmed, and unlisted content is marked as not confirmed', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  globalThis.browserSession = 'session-1';
  globalThis.browserSnapshot = { status: 'ok', url: 'https://shop.example.test/cart', title: 'Cart', activeDialog: null, tabs: [], tabCount: 1, tabsKnown: true };
  const seen = streamRounds(say('ok'));
  await runOnce(user);
  assert.match(systemText(seen), /Tabs: 1 open \(confirmed by the session snapshot\)/);
  assert.match(systemText(seen), /Not confirmed: whether the page has hidden, off-screen, or unlisted content/);
});

// ── Phase 1: one image budget, and search that is never silently dropped ──
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const chipsOf = (chatId = 'c1') => savedMessages(chatId).filter((m) => m.role === 'assistant').at(-1)?.chips ?? [];
const imageUrls = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').map((p) => p.image_url.url) : []));

test('a reply with an image and no research service says research did not run, and offers no built-in search', async () => {
  const photo = { ...userMsg('u1', 'What is in this photo?'), images: [JPEG] };
  seedChats([['c1', 'Chat', [photo]]]);
  classifierReply('{"mode":"answer"}');
  globalThis.mockResearch = { status: async () => ({ available: false, reason: 'not_signed_in' }) };
  const seen = streamRounds(say('It looks like a desk.'));
  await runOnce(photo);
  assert.equal(lastPrompt().webSearchAvailable, false, 'the prompt says built-in search is unavailable');
  assert.deepEqual(offeredNames(seen[0].options).filter((n) => n === 'browser_search' || n.startsWith('research_')), []);
  assert.equal(lastPrompt().researchTools, false);
  assert.equal(lastPrompt().researchUnavailable, 'Sign in to cloud sync to use web research.', 'the prompt is told why research cannot run');
  const chip = chipsOf().find((c) => c.label === 'Web research not used');
  assert.ok(chip, 'the research that did not run is visible on the reply');
  assert.equal(chip.ok, false);
  assert.match(chip.detail, /Sign in to cloud sync to use web research\. This reply answered without checking current sources\./);
  globalThis.mockResearch = null;
});

test('an image reply still gets research when the service is available', async () => {
  const photo = { ...userMsg('u1', 'What is in this photo, and is the brand still sold?'), images: [JPEG] };
  seedChats([['c1', 'Chat', [photo]]]);
  classifierReply('{"mode":"answer"}');
  globalThis.mockResearch = { status: async () => ({ available: true }) };
  const seen = streamRounds(say('It looks like a desk.'));
  await runOnce(photo);
  const offered = offeredNames(seen[0].options);
  assert.ok(offered.includes('research_search') && offered.includes('research_read'), 'the image model is offered research');
  assert.equal(lastPrompt().researchTools, true);
  assert.equal(offered.includes('browser_search'), false, 'built-in search is not used when research is available');
  assert.equal(chipsOf().some((c) => c.label === 'Web research not used'), false);
  globalThis.mockResearch = null;
});

test('a search that fails partway through is reported on the reply, not hidden', async () => {
  const user = userMsg('u1', 'What changed in the news today?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  streamRounds({ text: 'Here is what I know.', toolCalls: [], webSearchSkipped: true, webSearchSkipReason: 'error' });
  await runOnce(user);
  const chip = chipsOf().find((c) => c.label === 'Web search not used');
  assert.ok(chip);
  assert.match(chip.detail, /failed partway through, so this reply continued without it and does not include a fresh web check/);
});

test('a plain text reply with search available shows no search notice', async () => {
  const user = userMsg('u1', 'How much did I earn?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  streamRounds(say('Nothing to report.'));
  await runOnce(user);
  assert.equal(chipsOf().some((c) => c.label === 'Web search not used'), false);
  assert.equal(chipsOf().some((c) => c.label === 'Image limit reached'), false);
});

test('an image over the model limit is reduced to the limit, the newest is kept, and the user is told', async () => {
  const older = [1, 2, 3].map((n) => ({ ...userMsg(`h${n}`, `photo ${n}`), images: [`data:image/jpeg;base64,${Buffer.from(`old${n}`).toString('base64')}`] }));
  const latest = userMsg('u-latest', 'Compare these with the page I have open.');
  seedChats([['c1', 'Chat', [...older, latest]]]);
  classifierReply('{"mode":"answer"}');
  globalThis.browserSession = 'session-1';
  const SHOT = 'data:image/jpeg;base64,c2NyZWVu';
  globalThis.mockGroq.tool = async (name) => (name === 'browser_screenshot'
    ? { label: 'Took a screenshot of the hosted browser', ok: true, detail: '', image: SHOT }
    : { label: 'ok', ok: true, detail: '' });
  const seen = streamRounds(call('browser_screenshot', {}, 's1'), say('Done.'));
  // The whole conversation is the history here, so older photos reach the model as they would in the app.
  await runner.startAiRun({ chatId: 'c1', chatTitle: 'Chat', history: [...older, latest] });
  for (const [i, round] of seen.entries()) {
    assert.ok(imageUrls(round.messages).length <= 3, `round ${i} sends at most 3 images`);
  }
  const second = imageUrls(seen[1].messages);
  assert.equal(second.length, 3);
  assert.equal(second.at(-1), SHOT, 'the newest screenshot is kept');
  assert.equal(second.includes(older[0].images[0]), false, 'the oldest attached image is left out');
  const chip = chipsOf().find((c) => c.label === 'Image limit reached');
  assert.ok(chip, 'the user sees that an image was left out');
  assert.match(chip.detail, /1 earlier image left out: the image model takes up to 3 images in one reply/);
  globalThis.browserSession = null;
  globalThis.mockGroq.tool = async (name, args, ctx) => { globalThis.toolCalls.push({ name, args, ctx }); return { label: 'ok', ok: true, detail: '' }; };
});


// ── Phase 2: research through the real runner, with a fake research service ──
const HIT = { title: 'Acme recall notice', url: 'https://news.example.org/acme-recall', snippet: 'Acme recalled the X1 in March.', publishedAt: '2026-03-14' };
const researchService = (over = {}) => {
  globalThis.mockResearch = {
    status: async () => ({ available: true }),
    search: async () => [HIT],
    read: async (urls) => urls.map((url) => ({ url, status: 'read', content: 'Acme recalled the X1 model on 14 March 2026 because of a battery fault.' })),
    ...over,
  };
};

test('a research reply cites recorded sources, saves them with the reply, and reports each step', async () => {
  const user = userMsg('u1', 'Was the Acme X1 recalled?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  researchService();
  const seen = streamRounds(
    call('research_search', { query: 'Acme X1 recall 2026' }, 'r1'),
    call('research_read', { source: 'S1' }, 'r2'),
    say('Yes, it was recalled in March 2026 [S1]. The affected units are not stated [S9].'),
  );
  await runOnce(user);
  const reply = savedMessages('c1').filter((m) => m.role === 'assistant').at(-1);
  assert.equal(reply.sources.length, 1);
  assert.deepEqual(
    { id: reply.sources[0].id, url: reply.sources[0].url, publishedAt: reply.sources[0].publishedAt, checkedBy: reply.sources[0].checkedBy },
    { id: 'S1', url: HIT.url, publishedAt: '2026-03-14', checkedBy: 'read' },
  );
  assert.match(reply.text, /\[S1\]\(https:\/\/news\.example\.org\/acme-recall\)/, 'the citation links to the recorded address');
  assert.match(reply.text, /\[S9\]/, 'an unknown citation is left visible, not turned into a link');
  const labels = reply.chips.map((c) => c.label);
  assert.ok(labels.includes('Searched the web') && labels.includes('Read source') && labels.includes('Unlisted source cited'));
  assert.equal(reply.chips.find((c) => c.label === 'Unlisted source cited').ok, false);
  // The page text reached the model as a tool result, with its id.
  const toolText = seen[2].messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  assert.match(toolText, /\[S1\] Acme recall notice/);
  assert.match(toolText, /battery fault/);
  globalThis.mockResearch = null;
});

test('a later reply sees earlier sources as records, marked as not re-checked, without any new search', async () => {
  const earlier = { id: 'S1', url: HIT.url, title: HIT.title, publishedAt: HIT.publishedAt, checkedAt: '2026-12-01T10:00:00.000Z', checkedBy: 'read', excerpt: 'Acme recalled the X1.' };
  const first = userMsg('u1', 'Was the Acme X1 recalled?');
  const answer = { id: 'a1', role: 'assistant', text: 'Yes [S1](https://news.example.org/acme-recall).', ts: 200, sources: [earlier] };
  const next = userMsg('u2', 'And what did they say about the battery?');
  seedChats([['c1', 'Chat', [first, answer, next]]]);
  classifierReply('{"mode":"answer"}');
  researchService();
  const seen = streamRounds(say('The notice blames a battery fault [S1].'));
  await runner.startAiRun({ chatId: 'c1', chatTitle: 'Chat', history: [first, answer, next] });
  const system = seen[0].messages[0].content;
  assert.match(system, /\[S1\] Acme recall notice — https:\/\/news\.example\.org\/acme-recall — published 2026-03-14 — from an earlier reply, last checked 2026-12-01, not re-checked in this reply/);
  assert.match(system, /excerpt: Acme recalled the X1\./);
  assert.equal(seen[0].options.tools.some((t) => t.function?.name === 'research_search'), true, 'research is still offered for a follow-up');
  globalThis.mockResearch = null;
});

test('with research off, no research tool is offered and no research section is written', async () => {
  const user = userMsg('u1', 'What is the latest news on Acme?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  localStorage.setItem('sc.ai.prefs', JSON.stringify({ controlEnabled: true, researchMode: false }));
  researchService({ status: async () => { throw new Error('the service must not be asked when research is off'); } });
  const seen = streamRounds(say('No search was run.'));
  await runOnce(user);
  assert.equal(offeredNames(seen[0].options).some((n) => n.startsWith('research_')), false);
  assert.equal(seen[0].messages[0].content.includes('Research sources for this chat'), false);
  localStorage.removeItem('sc.ai.prefs');
  globalThis.mockResearch = null;
});

// ── Task plans: a complex request is planned read-only, then followed only after approval ──
const PLAN_ARGS = {
  goal: 'Mark the solar job as done',
  steps: [{ text: 'Read the job record', needs_approval: false }, { text: 'Set the status to done', needs_approval: true }],
  verified: [{ claim: 'The job is pending', evidence: 'Job status: pending' }],
  assumptions: ['The customer has paid'],
  risks: ['Status change needs your approval'],
};
const runWith = (history, chatId = 'c1') => runner.startAiRun({ chatId, chatTitle: 'Chat', history });
const storedChat = () => savedMessages('c1');
const planOf = (chatId = 'c1') => savedMessages(chatId).filter((m) => m.plan).at(-1)?.plan;
const planMsg = (status, steps = PLAN_ARGS.steps) => ({
  id: 'p1', role: 'assistant', text: 'Plan', ts: 2,
  plan: { id: 'plan-1', goal: PLAN_ARGS.goal, steps: steps.map((s) => ({ text: s.text, needsApproval: !!s.needs_approval, status: 'pending' })), verified: [], assumptions: [], risks: [], status },
});

test('a complex action is planned in a read-only reply: no change tools are offered, and the plan waits for approval', async () => {
  setControl(true);
  const user = userMsg('u1', 'Mark the solar job as done and tell the customer');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action","complexity":"complex","missing":[]}');
  mockGroq.tool = async (name, args) => { toolCalls.push({ name, args }); return { label: 'Job status', ok: true, detail: 'pending' }; };
  const seen = streamRounds(call('read_app', {}, 'r1'), call('propose_plan', PLAN_ARGS, 'p1'));
  const outcome = await runOnce(user);
  assert.equal(outcome.status, 'done');
  assert.equal(offersWrites(seen[0].options), false, 'no change tools in a planning reply');
  assert.ok(offeredNames(seen[0].options).includes('propose_plan'));
  assert.ok(!offeredNames(seen[0].options).includes('browser_click_text'), 'no browser actions in a planning reply');
  assert.equal(toolCalls.length, 1, 'only the read tool ran; nothing was changed');
  const plan = planOf();
  assert.equal(plan.status, 'proposed');
  assert.equal(plan.steps[1].needsApproval, true);
  assert.deepEqual(plan.verified.map((v) => v.claim), ['The job is pending'], 'the claim matches a result from this chat');
  assert.ok(plan.assumptions.includes('The customer has paid'));
});

test('a complex request with missing details asks first and does not propose a plan', async () => {
  setControl(true);
  const user = userMsg('u1', 'Fix my money entries');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action","complexity":"complex","missing":["Which entries are wrong?"]}');
  const seen = streamRounds(say('Which entries are wrong, and what should they say?'));
  await runOnce(user);
  assert.match(systemText(seen), /Which entries are wrong\?/);
  assert.equal(planOf(), undefined);
  assert.match(savedMessages('c1').at(-1).text, /Which entries are wrong/);
});

test('a simple action is not planned', async () => {
  setControl(true);
  const user = userMsg('u1', 'Delete this job');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action","complexity":"simple","missing":[]}');
  const seen = streamRounds(say('Done.'));
  await runOnce(user);
  assert.ok(!offeredNames(seen[0].options).includes('propose_plan'));
  assert.equal(planOf(), undefined);
});

test('an approved plan is carried out: a step is done only with evidence from this chat, and progress is saved', async () => {
  setControl(true);
  const approval = userMsg('u2', 'Approved. Carry out the plan.');
  seedChats([['c1', 'Chat', [userMsg('u1', 'Mark the solar job as done'), planMsg('approved'), approval]]]);
  classifierReply('{"mode":"answer"}');
  mockGroq.tool = async (name, args) => { toolCalls.push({ name, args }); return name === 'read_app' ? { label: 'Job status', ok: true, detail: 'pending' } : { label: 'ok', ok: true, detail: '' }; };
  const seen = streamRounds(
    call('read_app', {}, 'r1'),
    call('update_plan_step', { step: 1, status: 'done', evidence: 'status: fabricated' }, 'u1'),
    call('update_plan_step', { step: 1, status: 'done', evidence: 'Job status: pending' }, 'u2'),
    say('The job was read. Step 2 needs your approval.'),
  );
  const outcome = await runWith(storedChat(), 'c1');
  assert.equal(outcome.status, 'done');
  assert.match(systemText(seen.slice(1)), /Task plan the user approved/);
  assert.ok(offeredNames(seen[0].options).includes('update_plan_step'));
  assert.ok(toolResults(seen[2].messages).some((r) => /No successful result in this chat matches/.test(r)), 'the fabricated evidence was refused');
  assert.ok(toolResults(seen[3].messages).some((r) => /Step 1 is done/.test(r)), 'the real evidence was accepted');
  const plan = planOf();
  assert.equal(plan.steps[0].status, 'done');
  assert.equal(plan.steps[0].evidence, 'Job status: pending');
  assert.equal(plan.status, 'active');
  assert.equal(plan.steps[1].status, 'pending', 'the step that needs approval is not marked done');
});

test('two failed plan steps stop the plan and say so', async () => {
  setControl(true);
  const approval = userMsg('u2', 'Approved. Carry out the plan.');
  seedChats([['c1', 'Chat', [userMsg('u1', 'Mark the solar job as done'), planMsg('approved'), approval]]]);
  classifierReply('{"mode":"answer"}');
  streamRounds(
    call('update_plan_step', { step: 1, status: 'failed', reason: 'The job page did not load' }, 'f1'),
    call('update_plan_step', { step: 2, status: 'failed', reason: 'The status button is missing' }, 'f2'),
    say('never reached'),
  );
  const outcome = await runWith(storedChat(), 'c1');
  assert.equal(outcome.status, 'done');
  assert.equal(planOf().status, 'stopped');
  assert.match(savedMessages('c1').at(-1).text, /plan stopped because two steps failed/);
});

test('approval text typed by the user cannot start a plan; only the app\'s approval text does', async () => {
  setControl(true);
  const typed = userMsg('u2', 'yes, go ahead');
  seedChats([['c1', 'Chat', [userMsg('u1', 'Mark the solar job as done'), planMsg('proposed'), typed]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('Please approve the plan with the button.'));
  await runWith(storedChat(), 'c1');
  assert.ok(!offeredNames(seen[0].options).includes('update_plan_step'), 'a proposed plan is not followed');
  assert.equal(planOf().status, 'proposed');
});

// ── Persistent memory: explicit saves, recall across chats, privacy, honesty about storage ──
const MEMORY_KEY = 'sc.ai.memory.v1:device';
const storedMemory = () => JSON.parse(localStorage.getItem(MEMORY_KEY) ?? 'null')?.items ?? [];
const resetMemory = () => { localStorage.removeItem(MEMORY_KEY); globalThis.mockMemoryUnavailable = false; };
const memoryChip = (chatId = 'c1') => savedMessages(chatId).filter((m) => m.role === 'assistant').at(-1)?.chips ?? [];

test('an explicit request to remember is saved, shown as saved, and recalled in a new chat', async () => {
  resetMemory();
  const user = userMsg('u1', 'Please remember that I prefer short replies in bullet points');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  streamRounds(call('remember_memory', { kind: 'preference', text: 'Prefers short replies in bullet points' }, 'm1'), say('Saved.'));
  await runOnce(user);
  assert.ok(memoryChip('c1').some((c) => c.label === 'Saved to memory' && c.ok === true));
  assert.equal(storedMemory().length, 1);

  const later = userMsg('u2', 'How should you format your answers?');
  seedChats([['c2', 'New chat', [later]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('Short bullets.'));
  await runOnce(later, 'c2');
  assert.match(systemText(seen), /Prefers short replies in bullet points/);
  assert.equal(offeredNames(seen[0].options).includes('remember_memory'), false, 'no memory write without a request');
});

test('a memory write is refused when the model asks for one without the user asking to remember', async () => {
  resetMemory();
  const user = userMsg('u1', 'What is the weather like?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(call('remember_memory', { kind: 'preference', text: 'Likes rain' }, 'm1'), say('It is sunny.'));
  await runOnce(user);
  assert.equal(offeredNames(seen[0].options).includes('remember_memory'), false);
  assert.equal(storedMemory().length, 0);
});

test('a request not to remember blocks writes for that reply, and the reply does not claim a save', async () => {
  resetMemory();
  const user = userMsg('u1', "Don't remember that I was late with the rent today");
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('Understood, I will not keep that.'));
  await runOnce(user);
  assert.equal(offeredNames(seen[0].options).includes('remember_memory'), false);
  assert.equal(storedMemory().length, 0);
  assert.equal(memoryChip('c1').some((c) => /Saved to memory/.test(c.label)), false);
});

test('when memory cannot be checked, the reply says so and offers no memory tools', async () => {
  resetMemory();
  globalThis.mockMemoryUnavailable = true;
  const user = userMsg('u1', 'Remember that I like tea');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('I cannot save that right now.'));
  await runOnce(user);
  assert.match(systemText(seen), /Memory is unavailable for this reply/);
  assert.equal(offeredNames(seen[0].options).includes('remember_memory'), false);
  globalThis.mockMemoryUnavailable = false;
});

test('forgetting a named memory removes it and reports the deletion', async () => {
  resetMemory();
  localStorage.setItem(MEMORY_KEY, JSON.stringify({ version: 1, items: [{ id: 'mtea', kind: 'preference', key: 'tea', text: 'Likes tea', durable: true, createdAt: 1, updatedAt: 1, verifiedAt: 1 }] }));
  const user = userMsg('u1', 'Forget that I like tea');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(call('update_memory', { id: 'mtea', action: 'forget' }, 'f1'), say('Deleted.'));
  await runOnce(user);
  assert.match(systemText(seen), /\[mtea\] Likes tea/, 'the entry is listed with its id');
  assert.ok(memoryChip('c1').some((c) => c.label === 'Memory deleted' && c.ok === true));
  assert.equal(storedMemory().length, 0);
});

test('a memory write that fails to store is reported as not saved, and the chat says so', async () => {
  resetMemory();
  const user = userMsg('u1', 'Remember that I like tea');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const original = globalThis.localStorage;
  const failing = { getItem: (k) => original.getItem(k), removeItem: (k) => original.removeItem(k), setItem: (k, v) => { if (k === MEMORY_KEY) throw new Error('quota'); original.setItem(k, v); } };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: failing });
  try {
    streamRounds(call('remember_memory', { kind: 'preference', text: 'Likes tea' }, 'm1'), say('I could not save that.'));
    await runOnce(user);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original });
  }
  assert.ok(memoryChip('c1').some((c) => c.label === 'Not saved to memory' && c.ok === false));
  assert.equal(storedMemory().length, 0);
});

test('checked research sources are kept in memory with their address and only the date the source gave', async () => {
  resetMemory();
  const user = userMsg('u1', 'Was the Acme X1 recalled?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  researchService();
  streamRounds(
    call('research_search', { query: 'Acme X1 recall 2026' }, 'r1'),
    call('research_read', { source: 'S1' }, 'r2'),
    say('It was recalled in March 2026 [S1].'),
  );
  await runOnce(user);
  const saved = storedMemory().find((i) => i.kind === 'research');
  assert.ok(saved, 'research was saved');
  assert.equal(saved.sources[0].url, HIT.url);
  assert.equal(saved.sources[0].publishedAt, '2026-03-14');
  mockResearch = null;
});

test('a proposed plan is kept in memory as pending, so it can be picked up in a later chat', async () => {
  resetMemory();
  setControl(true);
  const user = userMsg('u1', 'Mark the solar job as done and tell the customer');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"action","complexity":"complex","missing":[]}');
  streamRounds(call('propose_plan', PLAN_ARGS, 'p1'));
  await runOnce(user);
  const task = storedMemory().find((i) => i.kind === 'task');
  assert.ok(task, 'the task was saved');
  assert.equal(task.state, 'pending');
  assert.equal(task.planId, planOf().id, 'the memory record is linked to the saved plan');
  assert.match(task.text, /Mark the solar job as done/);
});

test('an unrelated later request does not pull in an unfinished task', async () => {
  resetMemory();
  localStorage.setItem(MEMORY_KEY, JSON.stringify({ version: 1, items: [{ id: 't1', kind: 'task', key: 'p9', text: 'Draft the grant letter. Remaining: send it', state: 'pending', planId: 'p9', durable: true, createdAt: 1, updatedAt: 1, verifiedAt: 1 }] }));
  const user = userMsg('u1', 'What is a good name for a bakery?');
  seedChats([['c1', 'Chat', [user]]]);
  classifierReply('{"mode":"answer"}');
  const seen = streamRounds(say('Try Sweet Crumb.'));
  await runOnce(user);
  assert.equal(systemText(seen).includes('Draft the grant letter'), false);
});
