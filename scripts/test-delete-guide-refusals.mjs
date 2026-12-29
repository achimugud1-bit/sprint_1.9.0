// Guide deletion refusals: each refusal reason is explained, nothing is deleted, and a refused
// deletion is not offered Retry. Runs the REAL aiRunner, aiTools, plans, aiChat, and aiPrefs.
// Only the store, database, cloud sync, Groq, browser, and device modules are doubled.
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

// ── doubles for the device, network, and store boundaries ────────────────
function freshWorld({ signedIn = false, guides = {} } = {}) {
  const w = {
    authEmail: signedIn ? 'owner@example.test' : null,
    selectedDay: 8,
    settings: { scenario: 'A', clearance: false, clearanceDate: null },
    guides,
    toasts: [],
    touches: [], money: [], evidence: [], completion: {}, rituals: [],
  };
  w.getState = () => w;
  w.toast = (text) => w.toasts.push(text);
  w.deleteGuide = async (dayN, taskId) => {
    const old = w.guides[dayN];
    if (!old) throw new Error(`Day ${dayN} has no saved guide`);
    if (taskId === undefined) { delete w.guides[dayN]; return; }
    w.guides[dayN] = { ...old, sections: old.sections.filter((s) => s.taskId !== taskId), updatedAt: old.updatedAt + 1 };
  };
  return w;
}
const cloud = { on: false };

const doubles = {
  '../store/useStore': 'export const useStore = { getState: () => globalThis.__world.current };',
  './db': 'export const db = {}; export const enqueue = async () => {}; export const newId = () => "id";',
  './fileQueue': 'export function saveEvidence() { throw new Error("unexpected"); }',
  './nativeFile': 'export async function saveAndShare() { return { ok: false }; } export const bytesToBase64 = () => "";',
  '@capacitor/filesystem': 'export const Filesystem = {}; export const Directory = {}; export const Encoding = {};',
  '@capacitor/core': 'export const Capacitor = { isNativePlatform: () => false };',
  './supabase': 'export async function getCloudSyncContext() { return globalThis.__cloud.on ? { uid: "u1" } : null; }',
  './browserService': 'export const browserContextSnapshot = async () => ({ status: "ok", url: "", title: "", activeDialog: null, tabs: [], tabCount: 1 }); export const activeBrowserSessionId = async () => null; export const lastBrowserPageUrl = () => null; export const runActiveBrowserAction = async () => ({});',
  './speech': 'export async function speak() { return true; } export async function stopSpeaking() {}',
  './aiSync': 'export async function pushChat() {} export async function pushChatDelete() {}',
  './researchService': `export const defaultResearchApi = {
    status: async () => (globalThis.mockResearch?.status ? globalThis.mockResearch.status() : { available: false, reason: 'not_signed_in' }),
    search: async (query) => (globalThis.mockResearch?.search ? globalThis.mockResearch.search(query) : []),
    read: async (urls) => (globalThis.mockResearch?.read ? globalThis.mockResearch.read(urls) : []),
  };`,
  './groq': `export const GROQ_VISION_MODEL = 'vision';
    export const BROWSER_SEARCH_TOOL = { type: 'browser_search' };
    export class GroqError extends Error { constructor(m, o = {}) { super(m); this.kind = o.kind; this.retryAfterSec = o.retryAfterSec; } }
    export const isGroqAuthError = () => false;
    export const modelForGroq = () => 'text';
    export const toolsForGroq = (_m, tools) => tools;
    export const groqChat = (...a) => globalThis.__groq.chat(...a);
    export const groqStream = (...a) => globalThis.__groq.stream(...a);`,
  './aiPrompt': `export const CLASSIFIER_PROMPT = 'classify';
    export const buildSystemPrompt = (opts) => { globalThis.__prompts.push(opts); return 'system'; };`,
};
const doublesPlugin = {
  name: 'doubles',
  setup(b) {
    b.onResolve({ filter: /^(\.\.\/store\/useStore|\.\/(db|fileQueue|nativeFile|supabase|browserService|researchService|speech|aiSync|groq|aiPrompt)|@capacitor\/(core|filesystem))$/ }, ({ path }) => ({ path, namespace: 'double' }));
    b.onLoad({ filter: /.*/, namespace: 'double' }, ({ path }) => ({ contents: doubles[path] }));
  },
};

const tools = await loadModule(
  "export { executeTool, prepareApproval, requiresApproval, deleteGuideRefusal, explainGuideDeleteRefusal, APP_TOOLS } from './src/lib/aiTools'; export { saveAiPrefs, loadAiPrefs, DEFAULT_AI_PREFS } from './src/lib/aiPrefs'; export { loadPlans, takePlan } from './src/lib/plans';",
  [doublesPlugin],
);
const runner = await loadModule(
  "export * from './src/lib/aiRunner'; export * from './src/lib/aiChat';",
  [doublesPlugin],
);

// ── fixtures ──────────────────────────────────────────────────────────────
const CHAT = 'c1';
const section = (taskId, title = 'TASK · Offer') => ({ id: taskId ?? 'x', title, body: 'body', taskId });
const guideFive = () => ({ dayN: 5, title: 'DAY 5', raw: '## DAY 5', updatedAt: 10, sections: [section('d05-t1'), section('d05-t2', 'TASK 2 · Draft')] });
const guideEight = () => ({ dayN: 8, title: 'DAY 8', raw: '## DAY 8', updatedAt: 20, sections: [section('d08-t5', 'TASK 5 · Offer'), section('d08-t4', 'TASK 4 · Draft')] });
const guideOne = () => ({ dayN: 1, title: 'DAY 1', raw: '## DAY 1', updatedAt: 30, sections: [section('d01-t2', 'TASK 2 · Check')] });
const standardGuides = () => ({ 1: guideOne(), 5: guideFive(), 8: guideEight() });
const snapshot = () => JSON.stringify(globalThis.__world.current.guides);

const userMsg = (id, text) => ({ id, role: 'user', text, ts: 100 });
const say = (text) => ({ text, toolCalls: [], webSearchSkipped: false });
const callTool = (name, args) => ({ text: '', toolCalls: [{ id: 't1', type: 'function', function: { name, arguments: JSON.stringify(args) } }], webSearchSkipped: false });
const savedMessages = () => JSON.parse(localStorage.getItem('sc.ai.chats.v2')).chats.find((c) => c.id === CHAT).messages;
const seedChat = (messages) => localStorage.setItem('sc.ai.chats.v2', JSON.stringify({ chats: [{ id: CHAT, title: 'Chat', createdAt: 1, updatedAt: 1, messages }], activeId: CHAT }));

let prompts = [];
let offeredByRound = [];
function modelScript(...rounds) {
  let i = 0;
  globalThis.__groq = {
    chat: async () => '{"mode":"action"}',
    stream: async (_messages, options) => {
      offeredByRound.push((options?.tools ?? []).map((t) => t.function?.name ?? t.type));
      const step = rounds[Math.min(i++, rounds.length - 1)];
      return typeof step === 'function' ? step() : step;
    },
  };
}

/** One fresh request, built the way AiChat.send() builds it (no retry object). */
async function freshRequest(text) {
  const before = savedMessages();
  const history = [...before, userMsg(`u${before.length}`, text)];
  seedChat(history);
  offeredByRound = [];
  const outcome = await runner.startAiRun({ chatId: CHAT, chatTitle: 'Chat', history, retry: undefined });
  const after = savedMessages();
  return { outcome, reply: after[after.length - 1], added: after.slice(before.length + 1), prompt: prompts.at(-1), offered: offeredByRound[0] ?? [] };
}

/** Approve a proposed deletion exactly as AiChat.approvePlan does. */
async function approve(reply) {
  const plan = tools.takePlan(reply.planId, CHAT);
  return tools.executeTool(plan.operation.name, plan.operation.args, { approval: plan, controlEnabled: true });
}

const refusalChip = { label: 'Guide not deleted', ok: false };
const hasNoRetry = (messages) => assert.equal(runner.retrySource(messages), null, 'a refused deletion offers no Retry');

beforeEach(() => {
  storage.clear();
  prompts = [];
  globalThis.__prompts = prompts;
  cloud.on = false;
  globalThis.__cloud = cloud;
  globalThis.__world = { current: freshWorld({ guides: standardGuides() }) };
  tools.saveAiPrefs({ ...tools.DEFAULT_AI_PREFS, controlEnabled: true });
  seedChat([]);
});

// ── 1. Each refusal reason, from the same checks prepareApproval uses ─────
test('a signed-in account is refused as unsupported for now, and the reason says so', () => {
  globalThis.__world.current = freshWorld({ signedIn: true, guides: standardGuides() });
  assert.equal(tools.deleteGuideRefusal({ dayN: 8, taskId: 'd08-t5' }), 'signed_in');
  const why = tools.explainGuideDeleteRefusal({ dayN: 8, taskId: 'd08-t5' }, []);
  assert.match(why.text, /signed in and syncing to the cloud/);
  assert.match(why.text, /Nothing was deleted/);
});

test('a missing or malformed Day or task is refused as an invalid request', () => {
  for (const args of [{}, { dayN: 0 }, { dayN: 85 }, { dayN: '8' }, { dayN: 8, taskId: '' }, { dayN: 8, taskId: 7 }, { dayN: 8, extra: true }]) {
    assert.equal(tools.deleteGuideRefusal(args), 'invalid', JSON.stringify(args));
    const why = tools.explainGuideDeleteRefusal(args, []);
    assert.match(why.text, /needs a Day from 1 to 84/, JSON.stringify(args));
    assert.match(why.text, /Nothing was changed|Nothing was deleted/);
  }
});

test('a task ID that is not a task ID is refused as a bad task, and says what a task ID looks like', () => {
  assert.equal(tools.deleteGuideRefusal({ dayN: 8, taskId: 'task-two' }), 'bad_task');
  assert.match(tools.explainGuideDeleteRefusal({ dayN: 8, taskId: 'task-two' }, []).text, /“task-two” is not a valid task ID\. Task IDs look like d08-t5/);
});

test('a task that belongs to another day is refused as a wrong-day association, naming both days', () => {
  assert.equal(tools.deleteGuideRefusal({ dayN: 8, taskId: 'd05-t1' }), 'wrong_day');
  const why = tools.explainGuideDeleteRefusal({ dayN: 8, taskId: 'd05-t1' }, []);
  assert.match(why.text, /Task d05-t1 belongs to Day 5, not Day 8/);
  assert.match(why.text, /Nothing was deleted/);
});

test('a day with no saved guide is refused as not found, and nothing is claimed as already deleted', () => {
  assert.equal(tools.deleteGuideRefusal({ dayN: 9 }), 'no_guide');
  const why = tools.explainGuideDeleteRefusal({ dayN: 9 }, []);
  assert.match(why.text, /Day 9 has no saved guide, so there is nothing to delete/);
  assert.doesNotMatch(why.text, /already/);
});

test('a task with no saved section in an existing guide is refused as section not found', () => {
  assert.equal(tools.deleteGuideRefusal({ dayN: 8, taskId: 'd08-t9' }), 'no_section');
  assert.match(tools.explainGuideDeleteRefusal({ dayN: 8, taskId: 'd08-t9' }, []).text, /Day 8’s guide has no saved section for d08-t9/);
});

test('Day 1 as a whole guide is refused, and its task sections are not', () => {
  assert.equal(tools.deleteGuideRefusal({ dayN: 1 }), 'starter_day');
  assert.match(tools.explainGuideDeleteRefusal({ dayN: 1 }, []).text, /Day 1’s whole guide can’t be deleted/);
  assert.equal(tools.deleteGuideRefusal({ dayN: 1, taskId: 'd01-t2' }), 'ok');
});

// ── 2. Already deleted is recognised only from this chat's receipts ──────
test('a guide or section deleted earlier in this chat is reported as already deleted', () => {
  globalThis.__world.current = freshWorld({ guides: { 5: { ...guideFive(), sections: [section('d05-t2', 'TASK 2 · Draft')] } } });
  const earlierTask = [{ chips: [{ label: 'Guide deleted · d05-t1', ok: true }] }];
  const why = tools.explainGuideDeleteRefusal({ dayN: 5, taskId: 'd05-t1' }, earlierTask);
  assert.equal(tools.deleteGuideRefusal({ dayN: 5, taskId: 'd05-t1' }), 'no_section');
  assert.match(why.text, /The section for d05-t1 in Day 5’s guide was already deleted/);

  const earlierDay = [{ chips: [{ label: 'Guide deleted · Day 5', ok: true }] }];
  globalThis.__world.current = freshWorld({ guides: { 1: guideOne(), 8: guideEight() } });
  assert.match(tools.explainGuideDeleteRefusal({ dayN: 5 }, earlierDay).text, /Day 5’s guide was already deleted/);
  assert.match(tools.explainGuideDeleteRefusal({ dayN: 5, taskId: 'd05-t2' }, earlierDay).text, /already deleted/);
});

test('a failed deletion receipt does not make a guide look already deleted', () => {
  const failed = [{ chips: [{ label: 'Guide deleted · Day 5', ok: false }] }];
  assert.match(tools.explainGuideDeleteRefusal({ dayN: 9 }, failed).text, /has no saved guide/);
  assert.doesNotMatch(tools.explainGuideDeleteRefusal({ dayN: 9 }, failed).text, /already/);
});

// ── 3. The refusal and the proposal can never disagree ──────────────────
test('prepareApproval proposes a deletion exactly when the refusal check says ok', () => {
  globalThis.__world.current = freshWorld({ guides: standardGuides() });
  const cases = [
    {}, { dayN: 0 }, { dayN: 85 }, { dayN: '8' }, { dayN: 8, taskId: '' }, { dayN: 8, extra: true },
    { dayN: 8 }, { dayN: 1 }, { dayN: 1, taskId: 'd01-t2' }, { dayN: 8, taskId: 'd08-t5' }, { dayN: 8, taskId: 'd08-t4' },
    { dayN: 8, taskId: 'd08-t9' }, { dayN: 8, taskId: 'task-two' }, { dayN: 8, taskId: 'd05-t1' }, { dayN: 9 }, { dayN: 5, taskId: 'd05-t2' },
  ];
  for (const args of cases) {
    const proposed = tools.prepareApproval('delete_guide', args, CHAT) !== null;
    assert.equal(proposed, tools.deleteGuideRefusal(args) === 'ok', JSON.stringify(args));
  }
  globalThis.__world.current = freshWorld({ signedIn: true, guides: standardGuides() });
  assert.equal(tools.prepareApproval('delete_guide', { dayN: 8, taskId: 'd08-t5' }, CHAT), null, 'signed in: never proposed');
});

// ── 4. Through the real run: nothing deleted, explained, no Retry ───────
test('a signed-in fresh request is explained, saved as a receipt, deletes nothing, and offers no Retry', async () => {
  globalThis.__world.current = freshWorld({ signedIn: true, guides: standardGuides() });
  cloud.on = true;
  const before = snapshot();
  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd08-t5' }), say('Done.'));
  const req = await freshRequest('Delete the guide for task d08-t5 on Day 8');
  assert.equal(req.outcome.status, 'done');
  assert.ok(!req.reply.error, 'a refusal is not an error reply');
  assert.equal(req.reply.planId, undefined, 'no approval is offered');
  assert.deepEqual(req.reply.chips, [{ ...refusalChip, detail: 'Not available while signed in' }]);
  assert.match(req.reply.text, /signed in and syncing to the cloud/);
  assert.equal(snapshot(), before, 'nothing was deleted');
  hasNoRetry(savedMessages());
});

test('a section with no stored taskId is explained, deletes nothing, and offers no Retry', async () => {
  globalThis.__world.current = freshWorld({ guides: { 8: { ...guideEight(), sections: [section(undefined, 'TASK 5 · Offer')] } } });
  const before = snapshot();
  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd08-t5' }), say('Done.'));
  const req = await freshRequest('Delete the guide for task d08-t5 on Day 8');
  assert.equal(req.reply.planId, undefined);
  assert.match(req.reply.text, /Day 8’s guide has no saved section for d08-t5/);
  assert.equal(snapshot(), before);
  hasNoRetry(savedMessages());
});

test('a repeat request after an approved deletion is explained as already deleted, and removes nothing else', async () => {
  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd08-t5' }), say('Done.'));
  const first = await freshRequest('Delete the guide for task d08-t5 on Day 8');
  assert.ok(first.reply.planId, 'the first request is proposed for approval');
  const result = await approve(first.reply);
  assert.equal(result.ok, true);
  // AiChat records the approved receipt on the plan message.
  const withReceipt = savedMessages().map((m) => (m.id === first.reply.id ? { ...m, chips: [...(m.chips ?? []), result] } : m));
  seedChat(withReceipt);
  const afterFirst = snapshot();
  assert.deepEqual(globalThis.__world.current.guides[8].sections.map((s) => s.taskId), ['d08-t4']);

  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd08-t5' }), say('Done.'));
  const second = await freshRequest('Delete the guide for task d08-t5 on Day 8');
  assert.match(second.reply.text, /section for d08-t5 in Day 8’s guide was already deleted/);
  assert.equal(second.reply.planId, undefined);
  assert.equal(snapshot(), afterFirst, 'the repeat changes nothing');
  hasNoRetry(savedMessages());
});

test('a wrong-day request is explained through the run, and nothing is deleted', async () => {
  const before = snapshot();
  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd05-t1' }), say('Done.'));
  const req = await freshRequest('Delete task d05-t1 from the Day 8 guide');
  assert.match(req.reply.text, /Task d05-t1 belongs to Day 5, not Day 8/);
  assert.equal(req.reply.planId, undefined);
  assert.equal(snapshot(), before);
  hasNoRetry(savedMessages());
});

test('a signed-out request for a valid task still reaches approval, unchanged', async () => {
  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd08-t5' }), say('Done.'));
  const req = await freshRequest('Delete the guide for task d08-t5 on Day 8');
  assert.equal(req.reply.text, 'Review this change before approving it.');
  assert.ok(req.reply.planId);
  assert.equal(req.reply.chips, undefined);
  const result = await approve(req.reply);
  assert.equal(result.ok, true);
  assert.deepEqual(globalThis.__world.current.guides[8].sections.map((s) => s.taskId), ['d08-t4']);
});

test('a genuine retry of a failed reply still runs with write tools off', async () => {
  seedChat([userMsg('u1', 'Delete the guide for task d08-t5 on Day 8'), { id: 'a1', role: 'assistant', text: 'Groq could not complete the reply.', error: true, ts: 101 }]);
  const messages = savedMessages();
  const retry = runner.retrySource(messages);
  assert.ok(retry, 'a genuine failure can still be retried');
  const before = snapshot();
  modelScript(callTool('delete_guide', { dayN: 8, taskId: 'd08-t5' }), say('I can’t change the guide in this reply.'));
  offeredByRound = [];
  await runner.startAiRun({ chatId: CHAT, chatTitle: 'Chat', history: retry.history, retry });
  assert.equal(prompts.at(-1).writeBlock, 'retry');
  assert.equal(offeredByRound[0].includes('delete_guide'), false);
  assert.equal(snapshot(), before);
});
