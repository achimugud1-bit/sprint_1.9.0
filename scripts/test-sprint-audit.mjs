// Run with: node --test scripts/test-sprint-audit.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { build } = await import(process.env.ESBUILD_MODULE || 'esbuild');
const root = fileURLToPath(new URL('../', import.meta.url));
const mocks = {
  react: `export const useState = (init) => globalThis.sprintTestHooks.state(init);
    export const useId = () => 'test-id';`,
  'react/jsx-runtime': `export const jsx = (type, props) => ({ type, props });
    export const jsxs = jsx; export const Fragment = 'fragment';`,
  'lucide-react': `export const Check = 'check-icon', Zap = 'zap-icon', Lock = 'lock-icon', BookOpen = 'book-icon';`,
  '../store/useStore': `export const useStore = (select) => select(globalThis.sprintTestStore);
    useStore.getState = () => globalThis.sprintTestStore;`,
  './EvidenceSlot': `export default 'evidence-slot';`,
  './TaskGuide': `export default 'task-guide';`,
};
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { contents: `export * from './src/lib/compute';
    export * from './src/lib/recordDates'; export * from './src/lib/ritualDraft';
    export * from './src/lib/guideSplit'; export { default as TaskRow } from './src/components/TaskRow';
    export { default as Coach } from './src/screens/Coach';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', write: false,
  plugins: [{ name: 'mock-ui-boundaries', setup(builder) {
    builder.onResolve({ filter: /^(react(?:\/jsx-runtime)?|lucide-react|\.\.\/store\/useStore|\.\/(EvidenceSlot|TaskGuide))$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: mocks[path] }));
  } }],
});
const {
  DAYS, tasksForScenario, checkpointAnswer, countsForWeek, followupsDue, invoicesDue, weekOfDate, localIso,
  isIsoCalendarDate, moneyDateError, splitGuide, attachTaskIds, ritualFields, editRitualDraft, ritualDraftConflicts,
  TaskRow, Coach,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

const day = (n) => DAYS[n - 1];
const cp = (n, touches = [], money = [], completion) => checkpointAnswer(n, touches, money, [], new Date(2027, 2, 15, 12), completion);

test('all Scenario C days retain canonical tasks and evidence, with unique independent work blocks', () => {
  for (const d of DAYS) {
    const tasks = tasksForScenario(d, 'C');
    assert.deepEqual(tasks.map((t) => t.id), tasksForScenario(d, 'C').map((t) => t.id));
    assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length, `D${d.n} task IDs`);
    const slots = tasks.flatMap((t) => t.evidence ?? []);
    assert.equal(new Set(slots.map((s) => s.id)).size, slots.length, `D${d.n} evidence IDs`);
    const canon = new Map(d.tasks.map((t) => [t.id, t]));
    assert.deepEqual(tasks.filter((t) => canon.has(t.id)).map((t) => t.id), [...canon.keys()]);
    let seenPhone = false;
    for (const t of tasks) {
      if (t.device === 'phone') seenPhone = true;
      if (t.device === 'laptop') assert.equal(seenPhone, false, `D${d.n} laptop task after phone`);
      if (t.gated) assert.ok(t.fallback, `D${d.n} missing fallback`);
      if (canon.has(t.id)) {
        assert.equal(t.evidence, canon.get(t.id).evidence);
        assert.equal(t.gated, canon.get(t.id).gated);
      } else {
        assert.equal(t.evidence, undefined);
        assert.equal(t.auto, undefined);
      }
    }
  }
  const proposalDay = tasksForScenario(day(45), 'C');
  assert.deepEqual(proposalDay.map((t) => t.id), ['d45-t1', 'd45-c-h2-work', 'd45-t2', 'd45-study', 'd45-t3']);
  assert.equal(proposalDay[1].gated, true);
  assert.equal(proposalDay[2].gated, undefined);
  const deliveryDay = tasksForScenario(day(58), 'C');
  assert.equal(deliveryDay.find((t) => t.id === 'd58-t2').evidence[0].id, 'd58-t2-e1');
  assert.equal(deliveryDay.find((t) => t.id === 'd58-c-h3-work').evidence, undefined);
  assert.equal(tasksForScenario(day(71), 'C')[0].id, 'd71-t1');
});

test('Day 70 checks actual delivery independently of payment', () => {
  const check = (status, deliveredDate, platform = 'Fiverr') => cp(70, [], [{ status, deliveredDate, platform }]).state;
  for (const status of ['delivered', 'received']) {
    for (const date of [undefined, null, '', '2027-02-30', '2027-03-01']) assert.equal(check(status, date), 'NOT YET');
    assert.equal(check(status, '2027-02-28'), 'PASS');
  }
  assert.equal(check('active', '2027-02-28'), 'NOT YET');
  assert.equal(check('conversation', null), 'PASS');
  // Fiverr is restricted, so Day 70 now checks every logged client job, not only Fiverr rows.
  assert.equal(check('delivered', null, 'Direct'), 'NOT YET');
  assert.equal(check('delivered', '2027-02-28', 'Direct'), 'PASS');
});

test('Day 28 branches are distinct, and sent messages alone do not pass Day 7', () => {
  assert.equal(cp(28).branch, 'Zero replies');
  assert.equal(cp(28, [{ reply: true }]).branch, 'Replies but no hires');
  assert.equal(cp(28, [{ reply: true, status: 'chat' }]).branch, 'Chats but no closes');
  assert.equal(cp(28, [{ reply: false, status: 'chat' }]).branch, 'Chats but no closes');
  assert.equal(cp(28, [{ reply: true, status: 'chat', hired: true }]).state, 'PASS');
  const sent = Array.from({ length: 10 }, () => ({ sent: true }));
  assert.equal(cp(7, sent).state, 'NOT YET');
  assert.equal(cp(7, sent, [], { 'd07-t2': { done: true } }).state, 'PASS');
});

test('strict calendar validation protects weekly reports, reminders and status dates', () => {
  assert.ok(isIsoCalendarDate('2028-02-29'));
  for (const date of [null, '', '2027-02-29', '2027-02-31', '2027-2-01', '2027-02-01\n', '0000-12-21']) {
    assert.equal(isIsoCalendarDate(date), false);
    assert.equal(weekOfDate(date), null);
  }
  assert.equal(weekOfDate('2026-12-20'), null);
  assert.equal(weekOfDate('2026-12-21'), 1);
  assert.equal(weekOfDate('2027-03-14'), 12);
  assert.equal(weekOfDate('2027-03-15'), null);
  const touches = [{ date: '2027-03-03', sent: true }, { date: '2027-03-03', sent: false }, { date: '2027-02-31', sent: true, reply: true }];
  const money = [{ status: 'received', receivedDate: '2027-03-03', net: 5 }, { status: 'received', receivedDate: '2027-02-31', net: 20 }];
  assert.deepEqual(countsForWeek(touches, money, 11), { touches: 1, replies: 0, hires: 0, received: 5 });
  assert.equal(followupsDue([touches[2]], new Date(2027, 2, 6)).length, 0);
  assert.equal(invoicesDue([{ status: 'delivered', deliveredDate: '2027-02-31' }], new Date(2027, 2, 6)).length, 0);
  assert.match(moneyDateError({ status: 'delivered', deliveredDate: '' }), /delivery date/);
  assert.match(moneyDateError({ status: 'received', receivedDate: null }), /payment date/);
  assert.match(moneyDateError({ status: 'active', deliveredDate: '2027-02-31' }), /delivery date/);
  assert.equal(moneyDateError({ status: 'received', receivedDate: '2027-03-03' }), null);
  assert.equal(moneyDateError({ status: 'delivered', deliveredDate: '2027-03-03' }), null);
});

test('numbered sections beat title guesses and literal fence content stays intact', () => {
  const prose = ['## Day guide', '~~~md', '## fake intro heading', '---', '~~~', '### Write proposals', 'guess',
    '## TASK 1', '  ````md', '```', '### TASK 99', '## DAY CHECKLIST', '  ````',
    'TASK 2', 'two', '### Task 2 · duplicate', 'keep but do not link', '### Review', 'exact single word',
    '## Checklist', '- [ ] check'].join('\n');
  const { title, sections } = splitGuide(prose, ['Write proposals', 'Name', 'Review']);
  assert.equal(title, 'Day guide');
  assert.equal(new Set(sections.map((s) => s.id)).size, sections.length);
  const linked = attachTaskIds(sections, ['a', 'b', 'c']);
  assert.match(linked[0].body, /~~~md\n## fake intro heading\n---\n~~~/);
  assert.equal(linked.find((s) => s.title === 'Write proposals').taskId, undefined);
  assert.equal(linked.find((s) => s.title === 'TASK 1').taskId, 'a');
  assert.equal(linked.find((s) => s.title === 'TASK 1').body, '  ````md\n```\n### TASK 99\n## DAY CHECKLIST\n  ````');
  assert.equal(linked.find((s) => s.title === 'TASK 2').taskId, 'b');
  assert.equal(linked.find((s) => s.title === 'Task 2 · duplicate').taskId, undefined);
  assert.equal(linked.find((s) => s.title === 'Review').taskId, 'c');
  assert.equal(linked.find((s) => s.id === 'checklist').taskId, undefined);
  assert.ok(linked.every((s) => !('taskIndex' in s)));
});

test('ritual pristine values follow sync while edited fields retain their base revision', () => {
  const counts = { touches: 1, replies: 2, hires: 3, received: 4 };
  const initial = ritualFields(undefined, counts);
  const draft = editRitualDraft(undefined, initial, null, 'workedMost', 'My edit');
  const remote = { ...initial, workedMost: 'Remote review', touchesCount: 50, updatedAt: 10, week: 1 };
  const latest = ritualFields(remote, counts);
  assert.deepEqual({ ...latest, ...draft.edits }, { ...latest, workedMost: 'My edit', touchesCount: 50 });
  assert.equal(ritualDraftConflicts(undefined, 10), false);
  assert.equal(ritualDraftConflicts(draft, 10), true);
  const editedAgain = editRitualDraft(draft, latest, 10, 'receivedTotal', 15);
  assert.equal(editedAgain.basedOn, null);
  assert.equal(ritualDraftConflicts(editedAgain, 10), true);
  assert.equal(editRitualDraft(draft, latest, 10, 'workedMost', latest.workedMost), undefined);
});

function renderWithState(component, props) {
  const slots = [];
  return () => {
    let cursor = 0;
    globalThis.sprintTestHooks = { state(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    } };
    return component(props);
  };
}
const children = (el) => Array.isArray(el?.props?.children) ? el.props.children : [el?.props?.children];
function find(el, pred) {
  if (el && pred(el)) return el;
  for (const child of children(el)) {
    if (child && typeof child === 'object') {
      const match = Array.isArray(child) ? find({ props: { children: child } }, pred) : find(child, pred);
      if (match) return match;
    }
  }
}

test('compact task completion and expansion use sibling native keyboard controls', async () => {
  const task = day(45).tasks[0];
  const completion = {};
  const writes = [];
  globalThis.sprintTestStore = { settings: { clearance: true, muted: true }, completion,
    toggleTask: async (id, done) => { completion[id] = { done }; writes.push([id, done]); }, toast() {} };
  const render = renderWithState(TaskRow, { day: day(45), task });
  const row = () => children(render())[0];
  const [complete, expand] = children(row());
  assert.equal(row().props.onKeyDown, undefined);
  assert.equal(row().props.onClick, undefined);
  for (const button of [complete, expand]) {
    // Native button Enter/Space sends click; no app key handler can consume it.
    assert.equal(button.type, 'button');
    assert.equal(button.props.type, 'button');
    assert.equal(button.props.onKeyDown, undefined);
  }
  assert.equal(expand.props['aria-expanded'], false);
  complete.props.onClick();
  assert.equal(children(row())[1].props['aria-expanded'], false);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.deepEqual(writes, [[task.id, true]]);
  expand.props.onClick();
  assert.equal(children(row())[1].props['aria-expanded'], true);
  assert.deepEqual(writes, [[task.id, true]]);
});

test('clearance cancellation preserves settings while each confirmation records its own date', async () => {
  const writes = [];
  const settings = { clearance: true, clearanceDate: '2026-12-21', scenario: 'B' };
  globalThis.sprintTestStore = { settings, completion: {}, touches: [], money: [], rituals: [], selectedDay: 7,
    patchSettings: async (patch) => { writes.push(patch); Object.assign(settings, patch); }, toast() {} };
  const render = renderWithState(Coach);
  const control = (label) => find(render(), (el) => el.type === 'button' && (el.props['aria-label'] === label || el.props.children === label));
  control('Client work clearance').props.onClick();
  assert.equal(find(render(), (el) => el.type === 'input'), undefined);
  control('Choose another date').props.onClick();
  assert.equal(control('Turn off with this date').props.disabled, true);
  control('Keep it on').props.onClick();
  assert.deepEqual(writes, []);
  assert.equal(settings.clearanceDate, '2026-12-21');
  assert.equal(settings.clearance, true);
  control('Client work clearance').props.onClick();
  control('Choose another date').props.onClick();
  find(render(), (el) => el.type === 'input').props.onChange({ target: { value: '2026-12-22' } });
  control('Turn off with this date').props.onClick();
  await Promise.resolve();
  assert.deepEqual(writes, [{ clearance: false, clearanceDate: '2026-12-22' }]);
  control('Client work clearance').props.onClick();
  await Promise.resolve();
  control('Client work clearance').props.onClick();
  control('Turn off (record today)').props.onClick();
  assert.deepEqual(writes.slice(1), [{ clearance: true, clearanceDate: localIso() }, { clearance: false, clearanceDate: localIso() }]);
});
