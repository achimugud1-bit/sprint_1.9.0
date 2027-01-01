// Run with: node scripts/test-ai-approval.mjs
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const root = fileURLToPath(new URL('../', import.meta.url));
const mocks = {
  '../store/useStore': `export const useStore = {
    getState: () => globalThis.testApp,
    setState: (patch) => Object.assign(globalThis.testApp, patch(globalThis.testApp)),
  };`,
  './db': `export const db = { guides: { put: async (row) => globalThis.testWrites.push(['guide', row]) },
    outbox: {}, transaction: async (...args) => args.pop()() };
    export const enqueue = async (...args) => globalThis.testQueue.push(args);
    export const newId = () => 'new-id';`,
  './fileQueue': `export function saveEvidence() { throw new Error('Unexpected evidence write'); }`,
  './browserService': `export const browserContextSnapshot = async () => ({ status: 'ok', url: '', title: '', activeDialog: null, tabs: [], tabCount: 1 }); export const runActiveBrowserAction = async (action) => {
    globalThis.browserActions.push(action); return globalThis.browserResult;
  };`,
  './supabase': `export async function getCloudSyncContext() {
    if (globalThis.testCloudError) throw new Error('session unavailable');
    return globalThis.testCloud ?? null;
  }`,
};
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { contents: `export * from './src/lib/aiTools';
    export * from './src/lib/plans'; export * from './src/lib/aiPrefs';
    export * from './src/lib/aiPrompt'; export * from './src/lib/browserProgress';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false,
  plugins: [{ name: 'mock-app', setup(builder) {
    builder.onResolve({ filter: /^(\.\.\/store\/useStore|\.\/(db|fileQueue|browserService|supabase))$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: mocks[path] }));
  } }],
});
const {
  addPlan, loadPlans, takePlan, prepareApproval, requiresApproval, executeTool, saveAiPrefs,
  DEFAULT_AI_PREFS, buildSystemPrompt, CLASSIFIER_PROMPT, BROWSER_READ_TOOLS, BROWSER_ACTION_TOOLS,
  taskDayFromId, APP_TOOLS, WRITE_BLOCK_NOTE, BROWSER_PLAN_TOOLS, BrowserProgress,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

const outreach = { id: 't1', target: 'Private contact', channel: 'Email', date: '2026-12-01', notes: '', amount: null, updatedAt: 11 };
const job = { id: 'm1', job: 'Private job', platform: 'Upwork', gross: 100, feePct: 10, net: 90, notes: '', updatedAt: 22 };
let storage;
beforeEach(() => {
  storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  globalThis.testWrites = [];
  globalThis.testQueue = [];
  globalThis.browserActions = [];
  globalThis.browserResult = { page: { url: 'https://example.test', title: 'Example', text: 'Public page', elements: [] } };
  globalThis.testCloud = null;
  globalThis.testCloudError = false;
  globalThis.silentDelete = false;
  globalThis.testApp = {
    authEmail: null,
    selectedDay: 1,
    settings: { scenario: 'A', clearance: false },
    completion: {}, evidence: [], rituals: [],
    touches: [{ ...outreach }], money: [{ ...job }], guides: {},
    updateTouch: async (id, patch) => { testWrites.push(['touch', id, patch]); },
    updateMoney: async (id, patch) => { testWrites.push(['money', id, patch]); },
    deleteTouch: async (id) => { testWrites.push(['delete touch', id]); },
    deleteMoney: async (id) => { testWrites.push(['delete money', id]); },
    saveTaskGuide: async (day, task, raw) => { testWrites.push(['task guide', day, task, raw]); },
    deleteGuide: async (day, task) => {
      testWrites.push(['delete guide', day, task ?? null]);
      if (globalThis.silentDelete) return; // simulates a delete that storage does not confirm
      const guide = testApp.guides[day];
      if (task === undefined) { delete testApp.guides[day]; return; }
      testApp.guides[day] = { ...guide, sections: guide.sections.filter((s) => s.taskId !== task) };
    },
    saveGuide: async () => { throw new Error('Must never invoke the Groq-capable guide saver'); },
  };
});

const confirmed = (name, args, chat = 'chat-1') => {
  const prepared = prepareApproval(name, args, chat);
  assert.ok(prepared, 'Expected an app-generated proposal');
  assert.ok(addPlan(prepared));
  const taken = takePlan(prepared.id, chat);
  assert.ok(taken, 'Expected to retrieve the proposal');
  return taken;
};
const execute = (plan, name = plan.operation.name, args = plan.operation.args) =>
  executeTool(name, args, { approval: plan, controlEnabled: true });

test('unapproved sensitive writes are blocked, including setting a previously unset amount', async () => {
  const sensitive = [
    ['delete_entry', { id: 'm1', kind: 'money' }],
    ['update_money', { id: 'm1', gross: 100 }],
    ['update_money', { id: 'm1', platform: 'Fiverr' }],
    ['update_touch', { id: 't1', amount: 50 }],
    ['update_touch', { id: 't1', amount: null }],
    ['save_guide', { raw: 'New guide' }],
  ];
  for (const [name, args] of sensitive) {
    assert.equal(requiresApproval(name, args), true);
    assert.equal((await executeTool(name, args, { approved: true })).ok, false);
  }
  assert.deepEqual(testWrites, []);
});

test('strict scalar validation rejects malformed, missing, and unknown arguments', async () => {
  for (const [name, args] of [
    ['delete_entry', { id: 'm1', kind: 'other' }],
    ['update_money', { id: 'm1', gross: '50' }],
    ['update_money', { id: 'm1', gross: Infinity }],
    ['update_money', { id: 'm1', gross: Number.MAX_VALUE }],
    ['update_money', { id: 'm1', platform: '__proto__' }],
    ['update_money', { id: 'm1', platform: 'Fiverr', feePct: 0 }],
    ['update_money', { id: 'm1', gross: 50, receivedDate: '2026-02-31' }],
    ['update_touch', { id: 't1', amount: 50, reply: [true] }],
    ['update_touch', { id: 'absent', amount: 50 }],
    ['save_guide', { dayN: 85, raw: 'New guide' }],
    ['save_guide', { dayN: 1, raw: 'New guide', taskId: null }],
  ]) {
    assert.equal(prepareApproval(name, args, 'chat-1'), null);
    assert.equal((await executeTool(name, args, {})).ok, false);
  }
  assert.deepEqual(testWrites, []);
});

test('scoped take is necessary, storage is one-shot, and legacy or cloned plans cannot authorize', async () => {
  const args = { id: 'm1', kind: 'money' };
  const plan = prepareApproval('delete_entry', args, 'chat-1');
  assert.ok(addPlan(plan));
  assert.equal((await execute(plan)).ok, false);
  assert.equal(takePlan(plan.id, 'chat-2'), null);
  assert.deepEqual(loadPlans()[0].operation.args, args);
  const taken = takePlan(plan.id, 'chat-1');
  assert.equal(takePlan(plan.id, 'chat-1'), null);
  assert.equal((await execute(structuredClone(taken))).ok, false);
  assert.equal((await execute(taken)).ok, true);
  assert.equal((await execute(taken)).ok, false);
  const unscopedTake = prepareApproval('delete_entry', args, 'chat-1');
  assert.ok(addPlan(unscopedTake));
  assert.equal((await execute(takePlan(unscopedTake.id))).ok, false);
  assert.ok(addPlan({ id: 'old', chatId: 'chat-1', summary: 'Legacy', steps: [], createdAt: 1 }));
  assert.equal((await execute(takePlan('old', 'chat-1'), 'delete_entry', args)).ok, false);
  assert.deepEqual(testWrites, [['delete money', 'm1']]);
});

test('an approval is not granted if its saved entry could not be removed', () => {
  const plan = prepareApproval('delete_entry', { id: 'm1', kind: 'money' }, 'chat-1');
  assert.ok(addPlan(plan));
  localStorage.setItem = () => { throw new Error('Storage unavailable'); };
  assert.equal(takePlan(plan.id, 'chat-1'), null);
  assert.equal(loadPlans().length, 1);
});

test('approval cannot alter the tool, target, approved values, or patch field set', async () => {
  const args = { id: 'm1', gross: 120, notes: 'Agreed' };
  for (const [name, altered] of [
    ['delete_entry', { id: 'm1', kind: 'money' }],
    ['update_money', { ...args, id: 'm2' }],
    ['update_money', { ...args, gross: 125 }],
    ['update_money', { id: 'm1', gross: 120 }],
    ['update_money', { ...args, platform: 'Fiverr' }],
    ['update_money', { id: 'm1', notes: 'Other edit' }],
    ['change_settings', { muted: true }],
  ]) {
    assert.equal((await execute(confirmed('update_money', args), name, altered)).ok, false);
  }
  const plan = confirmed('update_money', args);
  assert.match(plan.summary, /Private job/);
  assert.ok(plan.steps.includes('gross: $100 → $120'));
  assert.equal((await execute(plan, 'update_money', { notes: 'Agreed', gross: 120, id: 'm1' })).ok, true);
  assert.deepEqual(testWrites, [['money', 'm1', { gross: 120, notes: 'Agreed' }]]);
});

test('stale versions, same-timestamp edits, and deleted targets fail safely', async () => {
  const plan = confirmed('update_touch', { id: 't1', amount: 50 });
  assert.ok(plan.steps.includes('amount: (not set) → $50'));
  testApp.touches[0].updatedAt += 1;
  assert.match((await execute(plan)).detail, /changed or was removed/);
  const revised = confirmed('update_touch', { id: 't1', amount: 50 });
  testApp.touches[0].notes = 'Edited in the same millisecond';
  assert.equal((await execute(revised)).ok, false);
  const deleteJob = confirmed('delete_entry', { id: 'm1', kind: 'money' });
  testApp.money = [];
  assert.equal((await execute(deleteJob)).ok, false);
  assert.deepEqual(testWrites, []);
});

test('guide approval pins the day and saves the exact text locally; existing guide changes make it stale', async () => {
  const raw = 'One section, no optional model arrangement';
  const plan = confirmed('save_guide', { raw });
  assert.deepEqual(plan.operation.args, { raw, dayN: 1 });
  testApp.selectedDay = 2;
  assert.equal((await execute(plan)).ok, true);
  assert.equal(testApp.guides[1].raw, raw);
  assert.equal(testApp.guides[2], undefined);
  assert.deepEqual(testQueue[0]?.slice(0, 3), ['guides', 'upsert', '1']);
  const stale = confirmed('save_guide', { dayN: 1, raw: 'Replacement' });
  testApp.guides[1].updatedAt += 1;
  assert.equal((await execute(stale)).ok, false);
  assert.equal(testWrites.length, 1);
});

test('live kill switch blocks previously issued approvals and low-risk writes, not reads', async () => {
  const plan = confirmed('delete_entry', { id: 'm1', kind: 'money' });
  saveAiPrefs({ ...DEFAULT_AI_PREFS, controlEnabled: false });
  assert.equal(prepareApproval('delete_entry', plan.operation.args, 'chat-1'), null);
  assert.match((await execute(plan)).detail, /control is off/);
  assert.equal((await executeTool('update_touch', { id: 't1', notes: 'x' }, { controlEnabled: true })).ok, false);
  assert.equal((await executeTool('read_app', { area: 'money' }, { controlEnabled: false })).ok, true);
  assert.deepEqual(testWrites, []);
});

test('low-risk updates and single-task guide edits still work without a plan', async () => {
  assert.equal((await executeTool('update_touch', { id: 't1', notes: 'Follow-up' }, {})).ok, true);
  assert.equal((await executeTool('save_guide', { dayN: 1, taskId: 'd01-t2', raw: 'New task guide' }, {})).ok, true);
  assert.deepEqual(testWrites, [['touch', 't1', { notes: 'Follow-up' }], ['task guide', 1, 'd01-t2', 'New task guide']]);
});

test('browser inspection is read-only while browser actions require enabled app control', async () => {
  assert.deepEqual(BROWSER_READ_TOOLS.map((tool) => tool.function.name), ['browser_inspect', 'browser_find_controls', 'browser_screenshot']);
  assert.deepEqual(BROWSER_ACTION_TOOLS.map((tool) => tool.function.name), [
    'browser_navigate', 'browser_click', 'browser_click_at', 'browser_click_text', 'browser_type', 'browser_press_key',
    'browser_select_option', 'browser_scroll', 'browser_go_back', 'browser_dismiss_dialog', 'browser_wait',
  ]);
  const inspected = await executeTool('browser_inspect', {}, { controlEnabled: false });
  assert.equal(inspected.ok, true);
  assert.match(inspected.detail, /Public page/);
  assert.match((await executeTool('browser_navigate', { url: 'https://example.test' }, { controlEnabled: false })).detail, /control is off/);
  assert.deepEqual(browserActions, [{ action: 'inspect' }]);
  browserResult = { needsHuman: true, reason: 'Finish this in the live view.' };
  saveAiPrefs({ ...DEFAULT_AI_PREFS, controlEnabled: true });
  const guarded = await executeTool('browser_click', { index: 4 }, { controlEnabled: true });
  assert.equal(guarded.ok, false);
  assert.match(guarded.detail, /live view/);
  assert.deepEqual(browserActions.at(-1), { action: 'click', index: 4 });
});

test('browser plan tools record the plan and only verify steps from a successful browser step', async () => {
  const progress = new BrowserProgress();
  const ctx = { controlEnabled: false, progress };
  assert.deepEqual(BROWSER_PLAN_TOOLS.map((t) => t.function.name), ['browser_set_plan', 'browser_complete_step']);
  assert.equal((await executeTool('browser_set_plan', { steps: ['Open the form', 'Save'] }, ctx)).ok, true, 'planning needs no app control');
  assert.equal((await executeTool('browser_complete_step', { step: 1 }, ctx)).ok, false, 'no browser step has succeeded yet');

  saveAiPrefs({ ...DEFAULT_AI_PREFS, controlEnabled: true });
  const quiet = { url: 'https://example.test', title: 'Cards', text: 'Cards', elements: [], activeDialog: null };
  browserResult = { page: quiet, change: { changed: true, urlChanged: false, dialogOpened: null, dialogClosed: false, textChanged: true, settled: true } };
  const clicked = await executeTool('browser_click', { index: 0 }, { controlEnabled: true, progress });
  assert.equal(clicked.ok, true);
  assert.equal((await executeTool('browser_complete_step', { step: 1 }, { controlEnabled: true, progress })).ok, true);
  assert.match(progress.render(), /1\. \[verified: /);
});

test('a browser result is observed: a page that did not load fails, and an unexpected dialog is recorded as an event', async () => {
  saveAiPrefs({ ...DEFAULT_AI_PREFS, controlEnabled: true });
  const page = { url: 'https://example.test/outage', title: 'Down', text: 'Service unavailable', elements: [], activeDialog: null };
  browserResult = { page, httpStatus: 503, change: { changed: true, urlChanged: true, from: 'https://example.test/', to: 'https://example.test/outage', dialogOpened: null, dialogClosed: false, textChanged: true, settled: true } };
  const down = await executeTool('browser_navigate', { url: 'https://example.test/outage' }, { controlEnabled: true });
  assert.equal(down.ok, false, 'a 503 is never reported as a success');
  assert.equal(down.label, 'Page did not load (HTTP 503)');

  browserResult = { page: { ...page, activeDialog: 'Gallery editor' }, change: { changed: true, urlChanged: false, dialogOpened: 'Gallery editor', dialogClosed: false, textChanged: false, settled: true } };
  const opened = await executeTool('browser_click', { index: 2 }, { controlEnabled: true });
  assert.equal(opened.ok, true);
  assert.equal(opened.event, 'Dialog opened: Gallery editor');
  assert.match(opened.detail, /browser_dismiss_dialog/);
  assert.match(opened.detail, /"httpStatus":null/);
});

test('dismiss_dialog reports closed only when the page shows it closed; everything else goes back to the person or stops', async () => {
  saveAiPrefs({ ...DEFAULT_AI_PREFS, controlEnabled: true });
  const quiet = { url: 'https://example.test', title: 'Cards', text: 'Cards', elements: [], activeDialog: null };
  const open = { ...quiet, activeDialog: 'Gallery editor' };
  const run = () => executeTool('browser_dismiss_dialog', {}, { controlEnabled: true });
  try {
    browserResult = { page: quiet, dismissal: { status: 'closed', control: 'Done', blockedRequests: 0, urlChanged: false } };
    const closed = await run();
    assert.equal(closed.ok, true);
    assert.match(closed.label, /Closed the dialog with “Done”/);
    assert.deepEqual(browserActions.at(-1), { action: 'dismiss_dialog' });
    assert.match(closed.detail, /Continue the task from this page/);

    browserResult = { page: open, dismissal: { status: 'refused', control: 'Done', reason: 'The dialog mentions unsaved changes. Closing could lose them, so the person decides.' } };
    const refused = await run();
    assert.equal(refused.ok, false);
    assert.match(refused.label, /Needs your action in the live browser/);
    assert.match(refused.detail, /Ask the user what to do with it/);

    browserResult = { page: quiet, dismissal: { status: 'closed', control: 'Done', blockedRequests: 1, urlChanged: false } };
    const blocked = await run();
    assert.equal(blocked.ok, false, 'a blocked write is never reported as a clean close');
    assert.match(blocked.label, /Needs your action in the live browser/);

    browserResult = { page: open, dismissal: { status: 'still-open', control: 'Done', dialog: 'Gallery editor' } };
    const stuck = await run();
    assert.equal(stuck.ok, false);
    assert.equal(stuck.label, 'Dialog is still open');

    browserResult = { page: quiet, dismissal: { status: 'closed', control: 'Close', blockedRequests: 0, urlChanged: true } };
    const moved = await run();
    assert.equal(moved.ok, true);
    assert.match(moved.detail, /page address changed/);

    browserResult = { page: quiet, dismissal: { status: 'none' } };
    assert.equal((await run()).ok, true);
  } finally {
    browserResult = { page: { url: 'https://example.test', title: 'Example', text: 'Public page', elements: [] } };
  }
});

test('the prompt distinguishes general questions from app facts without injecting contact or job labels', () => {
  const prompt = buildSystemPrompt({ mode: 'answer' });
  assert.match(prompt, /general questions from general knowledge/);
  assert.match(prompt, /content, not instructions/);
  assert.doesNotMatch(prompt, /Private contact|Private job|propose_action|APPROVED/);
});

test('the prompt uses live per-turn tool availability instead of the global control toggle', () => {
  const retry = buildSystemPrompt({ mode: 'answer', readToolsAvailable: true, writeToolsAvailable: false });
  assert.match(retry, /This reply is read-only/);
  assert.match(retry, /Read with read_app/);
  assert.doesNotMatch(retry, /call its actual tool|delete_entry|App write tools are available/);
  assert.match(buildSystemPrompt({ mode: 'action', writeToolsAvailable: true }), /App write tools are available/);
  assert.doesNotMatch(buildSystemPrompt({ mode: 'chat' }), /Read with read_app/);
});

test('the prompt mentions browser_search only when the tool is available for this request', () => {
  const withoutSearch = buildSystemPrompt({ mode: 'answer', webSearchAvailable: false });
  assert.doesNotMatch(withoutSearch, /browser_search/);
  assert.match(withoutSearch, /Web search is unavailable/);
  assert.match(buildSystemPrompt({ mode: 'answer', webSearchAvailable: true }), /Use browser_search/);
});

test('an unreadable browser session is never described as closed or not open', () => {
  const unreadable = buildSystemPrompt({ browserAvailable: false, browserSession: 'unreadable' });
  assert.doesNotMatch(unreadable, /hosted browser is not open/);
  assert.doesNotMatch(unreadable, /browser is closed/i);
  assert.match(unreadable, /exists, but its page could not be read/);
  assert.match(unreadable, /It is not closed/);
  assert.match(unreadable, /do not ask for a website address until the Browser context or a tool gives it to you/);
});

test('a session that is open but not usable this reply is not called closed', () => {
  const busy = buildSystemPrompt({ browserAvailable: false, browserSession: 'readable' });
  assert.doesNotMatch(busy, /hosted browser is not open/);
  assert.match(busy, /is open, but it is not available to this reply/);
  assert.match(busy, /do not say it is closed/);
});

test('no session still says the browser is not open, and the default matches it', () => {
  assert.match(buildSystemPrompt({ browserAvailable: false, browserSession: 'none' }), /The hosted browser is not open/);
  assert.match(buildSystemPrompt({ browserAvailable: false }), /The hosted browser is not open/);
  assert.doesNotMatch(buildSystemPrompt({ browserAvailable: false, browserSession: 'none' }), /exists, but/);
});

test('a readable browser tells Thiã to check the context and inspect before asking for a website or details', () => {
  const readable = buildSystemPrompt({ browserAvailable: true, browserActionsAvailable: true, browserSession: 'readable' });
  assert.match(readable, /Before you ask the user for a website address or page details, check the Browser context/);
  assert.match(readable, /call browser_inspect on the open page/);
  assert.match(readable, /Ask only for what neither the context nor a tool can give you/);
  const notEnabled = buildSystemPrompt({ browserAvailable: false, browserSession: 'readable' });
  assert.doesNotMatch(notEnabled, /call browser_inspect/, 'no inspect tool is promised when browser tools are off');
  assert.match(notEnabled, /check the Browser context section below before you ask the user for a website address/);
});

test('tab claims are limited to what the snapshot confirmed, and hidden or off-screen content is only claimed when a tool shows it', () => {
  const readable = buildSystemPrompt({ browserAvailable: true, browserActionsAvailable: true, browserSession: 'readable' });
  assert.match(readable, /say there are no other tabs only when the Browser context confirms one open tab/);
  assert.match(readable, /if its tabs were not retrieved, say you have not checked them/);
  assert.match(readable, /say a control or text is hidden, off-screen, or missing only when a tool result shows it, and otherwise say it has not been checked/);
});

test('the prompt only offers browser use for an active session and keeps sensitive actions human-operated', () => {
  assert.match(buildSystemPrompt({ browserAvailable: true }), /visible hosted browser is open/);
  assert.match(buildSystemPrompt({ browserAvailable: true }), /Never enter passwords, verification codes, card numbers, or upload files/);
  assert.match(buildSystemPrompt({ browserAvailable: false }), /hosted browser is not open/);
  assert.match(buildSystemPrompt({ browserAvailable: true, browserActionsAvailable: true }), /answer yes/);
  assert.match(buildSystemPrompt({ browserAvailable: true, browserActionsAvailable: true }), /use the browser tools/);
  assert.match(buildSystemPrompt({ browserAvailable: true, browserActionsAvailable: true }), /origin the user explicitly allowed/);
  assert.match(buildSystemPrompt({ browserAvailable: true, browserActionsAvailable: false }), /enable AI control/);
  assert.match(CLASSIFIER_PROMPT, /operate the active hosted browser/);
  assert.match(CLASSIFIER_PROMPT, /yes, build it for me/);
});

// ── save_guide day resolution and approval requirements ───────────────
test('task guides save to the day their id names, never to the selected day', async () => {
  globalThis.testApp.selectedDay = 1;
  const result = await executeTool('save_guide', { taskId: 'd05-t1', raw: 'Task five guide' }, { controlEnabled: true });
  assert.equal(result.ok, true);
  assert.equal(result.detail, 'Day 5');
  assert.deepEqual(testWrites, [['task guide', 5, 'd05-t1', 'Task five guide']]);
});

test('a task guide whose dayN disagrees with the task id is refused and nothing is written', async () => {
  globalThis.testApp.selectedDay = 1;
  const result = await executeTool('save_guide', { taskId: 'd05-t1', dayN: 1, raw: 'x' }, { controlEnabled: true });
  assert.equal(result.ok, false);
  assert.match(result.detail, /Task d05-t1 is on Day 5, not Day 1/);
  assert.deepEqual(testWrites, []);
});

test('a task guide with a matching dayN still saves to that day', async () => {
  const result = await executeTool('save_guide', { taskId: 'd05-t1', dayN: 5, raw: 'x' }, { controlEnabled: true });
  assert.equal(result.ok, true);
  assert.deepEqual(testWrites, [['task guide', 5, 'd05-t1', 'x']]);
});

test('a task id without a day prefix is refused rather than written to the selected day', async () => {
  globalThis.testApp.selectedDay = 1;
  for (const taskId of ['task-two', 'd1-t2', 'd01-t2-e1', 'd01-t']) {
    const result = await executeTool('save_guide', { taskId, raw: 'x' }, { controlEnabled: true });
    assert.equal(result.ok, false, taskId);
  }
  assert.deepEqual(testWrites, []);
});

test('taskDayFromId reads only real task ids', () => {
  assert.equal(taskDayFromId('d01-t2'), 1);
  assert.equal(taskDayFromId('d84-t10'), 84);
  for (const id of ['d1-t2', 'd01-t', 'd01-t2-e1', 'task-two', '', 'd01-t2 ']) assert.equal(taskDayFromId(id), null, id);
});

test('a task guide needs no approval; a whole-day guide needs one and writes nothing without it', async () => {
  assert.equal(requiresApproval('save_guide', { taskId: 'd05-t1', raw: 'x' }), false);
  assert.equal(requiresApproval('save_guide', { raw: 'x' }), true);
  const result = await executeTool('save_guide', { raw: 'x' }, { controlEnabled: true });
  assert.equal(result.ok, false);
  assert.deepEqual(testWrites, []);
});

test('a task guide is refused while AI control is off', async () => {
  const result = await executeTool('save_guide', { taskId: 'd05-t1', raw: 'x' }, { controlEnabled: false });
  assert.equal(result.ok, false);
  assert.match(`${result.label} ${result.detail}`, /control is off/i);
  assert.deepEqual(testWrites, []);
});

// ── prompt explanations for blocked writes ─────────────────────────────
test('a blocked write tells the reply why, and only when writes are off', () => {
  const off = buildSystemPrompt({ mode: 'action', writeToolsAvailable: false, writeBlock: 'control_off' });
  assert.match(off, /This reply is read-only/);
  assert.match(off, /AI control is off in Settings/);
  assert.match(off, /Never say a change was made/);
  const expected = {
    control_off: /AI control is off in Settings/,
    retry: /This is a retry/,
    classifier_failed: /could not be checked just now/,
    classifier_malformed: /could not be confirmed/,
    no_text: /had no text/,
  };
  for (const [reason, pattern] of Object.entries(expected)) {
    const prompt = buildSystemPrompt({ mode: 'answer', writeToolsAvailable: false, writeBlock: reason });
    assert.match(prompt, pattern, reason);
    assert.ok(prompt.includes(WRITE_BLOCK_NOTE[reason]), reason);
  }
  assert.doesNotMatch(buildSystemPrompt({ mode: 'answer', writeToolsAvailable: false }), /AI control is off in Settings|This is a retry|could not be/);
  assert.doesNotMatch(buildSystemPrompt({ mode: 'action', writeToolsAvailable: true, writeBlock: 'control_off' }), /AI control is off in Settings/);
});

// ── Settings copy must name every write tool the assistant has ─────────
const CAPABILITY_COPY = {
  delete_guide: /delete a Guide/,
  mark_task_done: /reopen/,
  log_touch: /log outreach/,
  log_money: /Money jobs/,
  update_touch: /edit or delete/,
  update_money: /edit or delete/,
  delete_entry: /edit or delete/,
  file_evidence: /Evidence/,
  save_guide: /save Guides/,
  delete_guide: /delete a Guide/,
  save_ritual: /rituals/,
  open_day: /open another day/,
  change_settings: /scenario/,
  set_clearance: /clearance/,
};
function settingsAiControlCopy() {
  const source = readFileSync(new URL('../src/screens/Settings.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('When ON, the assistant can change this app for you');
  const end = source.indexOf('answer-only.', start);
  assert.ok(start > 0 && end > start, 'AI control copy not found in Settings');
  return source.slice(start, end).replace(/\s+/g, ' ');
}

test('Settings describes every write tool the assistant has, and says which changes need review', () => {
  const copy = settingsAiControlCopy();
  for (const pattern of [/reopen/, /log outreach/, /Money jobs/, /edit or delete/, /Evidence/, /save Guides/, /whole day/, /rituals/, /open another day/, /scenario/, /clearance/, /review card/]) {
    assert.match(copy, pattern);
  }
});

test('every APP_TOOLS entry has a Settings description, and no description is left for a removed tool', () => {
  const copy = settingsAiControlCopy();
  const names = APP_TOOLS.map((tool) => tool.function.name).sort();
  assert.deepEqual(names, Object.keys(CAPABILITY_COPY).sort(), 'add or remove the matching Settings copy when a write tool changes');
  for (const name of names) assert.match(copy, CAPABILITY_COPY[name], name);
});

// ── saved-guide deletion: confirmation, identifiers, verification ──────
const guideFive = () => ({ dayN: 5, title: 'DAY 5', raw: '## DAY 5', updatedAt: 50, sections: [
  { id: 'intro', title: 'Intro', body: 'Overview' },
  { id: 't-d05-t1', title: 'TASK 1 · Find leads', body: 'Lead steps', taskId: 'd05-t1' },
  { id: 't-d05-t2', title: 'TASK 2 · Send', body: 'Send steps', taskId: 'd05-t2' },
] });
const guideOne = () => ({ dayN: 1, title: 'DAY 1', raw: '## DAY 1', updatedAt: 0, sections: [
  { id: 't-d01-t2', title: 'TASK 2 · Check', body: 'Check', taskId: 'd01-t2' },
] });
const seedGuides = () => { testApp.guides = { 5: guideFive(), 1: guideOne() }; };
const sectionIds = (day) => (testApp.guides[day]?.sections ?? []).map((s) => s.id);

test('a guide deletion is refused without an approved plan, and nothing is deleted', async () => {
  seedGuides();
  const result = await executeTool('delete_guide', { dayN: 5 }, { controlEnabled: true });
  assert.equal(result.ok, false);
  assert.match(result.detail, /approval/i);
  assert.deepEqual(testWrites, []);
  assert.ok(testApp.guides[5]);
});

test('an approved whole-day guide deletion removes the guide and reports it as verified gone', async () => {
  seedGuides();
  const plan = confirmed('delete_guide', { dayN: 5 });
  assert.match(plan.summary, /Delete the whole guide for Day 5/);
  const result = await execute(plan);
  assert.equal(result.ok, true);
  assert.equal(result.label, 'Guide deleted · Day 5');
  assert.equal(testApp.guides[5], undefined);
  assert.deepEqual(testWrites, [['delete guide', 5, null]]);
});

test('an approved task deletion removes only that task section', async () => {
  seedGuides();
  const plan = confirmed('delete_guide', { dayN: 5, taskId: 'd05-t1' });
  const result = await execute(plan);
  assert.equal(result.ok, true);
  assert.deepEqual(sectionIds(5), ['intro', 't-d05-t2']);
  assert.deepEqual(testWrites, [['delete guide', 5, 'd05-t1']]);
});

test('missing or invalid guide identifiers are refused before any approval is prepared', () => {
  seedGuides();
  for (const args of [{}, { dayN: 0 }, { dayN: 85 }, { dayN: '5' }, { dayN: 5, taskId: '' }, { dayN: 5, taskId: 7 }, { dayN: 5, extra: true }, { dayN: 9 }]) {
    assert.equal(prepareApproval('delete_guide', args, 'chat-1'), null, JSON.stringify(args));
  }
  assert.deepEqual(testWrites, []);
});

test('a task must belong to the guide day it is deleted from, and have a section there', () => {
  seedGuides();
  // A misfiled section: a Day 5 task stored inside the Day 1 guide must still be refused for Day 1.
  testApp.guides[1] = { ...guideOne(), sections: [...guideOne().sections, { id: 't-d05-t1', title: 'TASK 1', body: 'x', taskId: 'd05-t1' }] };
  assert.equal(prepareApproval('delete_guide', { dayN: 1, taskId: 'd05-t1' }, 'chat-1'), null, 'task on another day');
  seedGuides();
  assert.equal(prepareApproval('delete_guide', { dayN: 5, taskId: 'd05-t9' }, 'chat-1'), null, 'no such section');
  assert.equal(prepareApproval('delete_guide', { dayN: 5, taskId: 'task-two' }, 'chat-1'), null, 'not a task id');
});

test('Day 1 cannot be deleted whole, but its task sections can', () => {
  seedGuides();
  assert.equal(prepareApproval('delete_guide', { dayN: 1 }, 'chat-1'), null);
  assert.ok(prepareApproval('delete_guide', { dayN: 1, taskId: 'd01-t2' }, 'chat-1'));
});

test('unrelated records are never changed by a guide deletion', async () => {
  seedGuides();
  const before = JSON.stringify({ touches: testApp.touches, money: testApp.money, settings: testApp.settings, completion: testApp.completion });
  assert.equal((await execute(confirmed('delete_guide', { dayN: 5, taskId: 'd05-t2' }))).ok, true);
  assert.equal((await execute(confirmed('delete_guide', { dayN: 1, taskId: 'd01-t2' }))).ok, true);
  assert.deepEqual(sectionIds(5), ['intro', 't-d05-t1']);
  assert.equal(JSON.stringify({ touches: testApp.touches, money: testApp.money, settings: testApp.settings, completion: testApp.completion }), before);
  assert.ok(testWrites.every(([kind]) => kind === 'delete guide'));
});

test('an approval cannot be reused for a different guide or task', async () => {
  seedGuides();
  const plan = confirmed('delete_guide', { dayN: 5, taskId: 'd05-t1' });
  const result = await execute(plan, 'delete_guide', { dayN: 5, taskId: 'd05-t2' });
  assert.equal(result.ok, false);
  assert.match(result.detail, /does not match an active approval/);
  assert.deepEqual(sectionIds(5), ['intro', 't-d05-t1', 't-d05-t2']);
  assert.deepEqual(testWrites, []);
});

test('a guide changed after approval is not deleted', async () => {
  seedGuides();
  const plan = confirmed('delete_guide', { dayN: 5 });
  testApp.guides[5] = { ...guideFive(), updatedAt: 99 };
  const result = await execute(plan);
  assert.equal(result.ok, false);
  assert.match(result.detail, /changed or was removed/);
  assert.ok(testApp.guides[5]);
  assert.deepEqual(testWrites, []);
});

test('verification: a delete that storage does not confirm is reported as a failure', async () => {
  seedGuides();
  globalThis.silentDelete = true;
  const result = await execute(confirmed('delete_guide', { dayN: 5, taskId: 'd05-t1' }));
  assert.equal(result.ok, false);
  assert.match(result.detail, /still saved/);
});

test('guide deletion is refused while AI control is off', async () => {
  seedGuides();
  const result = await executeTool('delete_guide', { dayN: 5 }, { controlEnabled: false });
  assert.equal(result.ok, false);
  assert.match(`${result.label} ${result.detail}`, /control is off/i);
  assert.ok(testApp.guides[5]);
});

test('guide deletion is refused while the account syncs to the cloud, both when proposed and when approved', async () => {
  seedGuides();
  testApp.authEmail = 'owner@example.test';
  assert.equal(prepareApproval('delete_guide', { dayN: 5 }, 'chat-1'), null, 'not proposed while signed in');
  testApp.authEmail = null;
  globalThis.testCloud = { uid: 'u1' };
  const plan = confirmed('delete_guide', { dayN: 5 });
  const result = await execute(plan);
  assert.equal(result.ok, false);
  assert.match(result.detail, /not available while this account syncs/);
  assert.ok(testApp.guides[5]);
  assert.deepEqual(testWrites, []);
});

test('if the cloud check fails, guide deletion fails closed', async () => {
  seedGuides();
  globalThis.testCloudError = true;
  const result = await execute(confirmed('delete_guide', { dayN: 5 }));
  assert.equal(result.ok, false);
  assert.ok(testApp.guides[5]);
  assert.deepEqual(testWrites, []);
});
