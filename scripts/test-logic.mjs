// Runtime logic tests (Node) — bundle src/lib/compute.ts + fees + csv and exercise them.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function load(entry) {
  const res = await build({
    entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', loader: { '.md': 'text' },
    plugins: [{
      name: 'stub-vite-pdf-worker-url',
      setup(builder) {
        // These logic tests check document type detection, not PDF rendering in the browser.
        builder.onResolve({ filter: /^pdfjs-dist\/legacy\/build\/pdf\.worker\.min\.mjs\?url$/ }, () => ({
          path: 'pdf.worker.min.mjs', namespace: 'vite-asset',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'vite-asset' }, () => ({ contents: 'export default "/pdf.worker.min.mjs";' }));
      },
    }],
  });
  const dir = mkdtempSync(join(tmpdir(), 'sc-t-'));
  const file = join(dir, 'm.mjs');
  writeFileSync(file, res.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

const compute = await load('src/lib/compute.ts');
const fees = await load('src/lib/fees.ts');
const csv = await load('src/lib/csv.ts');
const { DAYS } = await load('src/data/days.ts');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
};

const iso = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return iso(d); };

// 1. follow-ups (day-3 / day-7)
const t = (date, reply = false, sent = true) => ({ id: crypto.randomUUID(), date, channel: 'WhatsApp', target: 'x', observation: '', sent, reply, hired: false, amount: null, received: false, status: 'sent', notes: '', updatedAt: 0 });
ok('followup due at day-3', compute.followupsDue([t(daysAgo(3))]).length === 1);
ok('followup due at day-7', compute.followupsDue([t(daysAgo(7))]).length === 1);
ok('no followup when replied', compute.followupsDue([t(daysAgo(3), true)]).length === 0);
ok('no followup at day-1', compute.followupsDue([t(daysAgo(1))]).length === 0);
ok('no followup when not sent', compute.followupsDue([t(daysAgo(3), false, false)]).length === 0);

// 2. invoice chase (>= 3 days delivered, not received)
const m = (status, deliveredDate = null, receivedDate = null) => ({ id: crypto.randomUUID(), job: 'j', platform: 'Fiverr', gross: 50, feePct: 20, net: 40, deliveredDate, receivedDate, status, notes: '', updatedAt: 0 });
ok('invoice chase at day-3', compute.invoicesDue([m('delivered', daysAgo(3))]).length === 1);
ok('no chase at day-2', compute.invoicesDue([m('delivered', daysAgo(2))]).length === 0);
ok('no chase when received', compute.invoicesDue([m('received', daysAgo(9), daysAgo(1))]).length === 0);

// 3. checkpoints
const many = (n) => Array.from({ length: n }, () => t('2026-12-25'));
const future = new Date('2026-12-20T12:00:00Z');
const past = new Date('2027-01-05T12:00:00Z');
ok('D14 PENDING before date', compute.checkpointAnswer(14, many(40), [], [], future).state === 'PENDING');
ok('D14 PASS at 30+', compute.checkpointAnswer(14, many(30), [], [], past).state === 'PASS');
ok('D14 NOT YET at 29', compute.checkpointAnswer(14, many(29), [], [], past).state === 'NOT YET');
const zeroReply = compute.checkpointAnswer(28, many(30), [], [], new Date('2027-01-20T12:00:00Z'));
ok('D28 zero-reply branch', zeroReply.branch === 'Zero replies', JSON.stringify(zeroReply));
const d56pass = compute.checkpointAnswer(56, [], [m('received')], [], new Date('2027-02-20T12:00:00Z'));
// one received $40 → NOT YET
ok('D56 NOT YET below 150', d56pass.state === 'NOT YET');
const big = { ...m('received'), gross: 200, net: 160 };
ok('D56 PASS at 150+', compute.checkpointAnswer(56, [], [big], [], new Date('2027-02-20T12:00:00Z')).state === 'PASS');

// 4. fees
ok('Fiverr 20%', fees.netOf(100, fees.feePctFor('Fiverr')) === 80);
ok('Upwork 10%', fees.netOf(100, fees.feePctFor('Upwork')) === 90);
ok('Direct 0%', fees.netOf(100, fees.feePctFor('Direct')) === 100);
ok('UDC 5%', fees.netOf(100, fees.feePctFor('Upwork Direct Contracts')) === 95);
ok('sumReceivedNet only received', fees.sumReceivedNet([
  { platform: 'Fiverr', gross: 100, feePct: 20, net: 80, status: 'received' },
  { platform: 'Fiverr', gross: 100, feePct: 20, net: 80, status: 'delivered' },
]) === 80);

// 5. calendar helpers
ok('week of Day1 = 1', compute.weekOfDate('2026-12-21') === 1);
ok('week of Day84 = 12', compute.weekOfDate('2027-03-14') === 12);
ok('week of Day42 = 6 (2027-01-31)', compute.weekOfDate('2027-01-31') === 6);
ok('week of Day43 = 7 (2027-02-01)', compute.weekOfDate('2027-02-01') === 7);

// 6. scenario variants (Season-2 workday D58)
const d58 = DAYS[57];
ok('D58 is season-2 work', d58.season === 2 && d58.type === 'work');
const cTasks = compute.tasksForScenario(d58, 'C');
ok('scenario C has study hour', cTasks.some((x) => x.cat === 'study' && x.minutes === 60), JSON.stringify(cTasks.map((x) => x.cat)));
const cMinutes = cTasks.reduce((a, x) => a + x.minutes, 0);
ok('scenario C ≈ 4h (200-300m incl. phone)', cMinutes >= 200 && cMinutes <= 300, `got ${cMinutes}`);
const aTasks = compute.tasksForScenario(d58, 'A');
ok('scenario A raises delivery ≥90m', aTasks.some((x) => (x.cat === 'client' || x.cat === 'proposal') && x.minutes >= 90));
ok('scenario B = base tasks', compute.tasksForScenario(d58, 'B').length === d58.tasks.length);

// 7. laptop-before-phone ordering across all days
let orderOk = true;
for (const d of DAYS) {
  let seenPhone = false;
  for (const task of d.tasks) {
    if (task.device === 'phone') seenPhone = true;
    else if (seenPhone && task.device === 'laptop') { orderOk = false; console.log('  order violation day', d.n, task.id); }
  }
}
ok('laptop tasks before phone tasks (all 84 days)', orderOk);

// 8. gated tasks all carry fallback
const gated = DAYS.flatMap((d) => d.tasks).filter((x) => x.gated);
ok('every gated task has a fallback', gated.length > 0 && gated.every((x) => Boolean(x.fallback)), `gated=${gated.length}`);

// 9. CSV escaping
const out = csv.toCsv(['a', 'b'], [['x,1', 'y"2']]);
ok('csv escaping', out === 'a,b\n"x,1","y""2"', JSON.stringify(out));

// ── 10. guide splitting (1.2.0) ──
const { splitGuide, attachTaskIds } = await load('src/lib/guideSplit.ts');

const SAMPLE = `Here is the intro text for the day walkthrough.

---

## DAY 5 · Tue 22 Dec 2026 · 4 hours

### TASK 1 · Do the thing (30 min)
Step one here.
**Step 2:** do more.

### TASK 2 · Other work (60 min)
Work text.

## DAY 5 CHECKLIST
- [ ] thing one
- [ ] thing two
`;
const g = splitGuide(SAMPLE, ['Do the thing', 'Other work']);
ok('guide: day title from ## header', g.title.includes('DAY 5'), g.title);
const gids = g.sections.map((x) => x.id);
ok('guide: intro + tasks + checklist', gids.includes('intro') && gids.includes('s1') && gids.includes('s2') && gids.includes('checklist'), gids.join(','));
const linked = attachTaskIds(g.sections, ['d05-t1', 'd05-t2']);
const l1 = linked.find((x) => x.id === 's1');
const l2 = linked.find((x) => x.id === 's2');
ok('guide: task 1 matched to d05-t1', l1 && l1.taskId === 'd05-t1', JSON.stringify(l1));
ok('guide: task 2 matched to d05-t2', l2 && l2.taskId === 'd05-t2', JSON.stringify(l2));
ok('guide: taskIndex markers removed', linked.every((x) => !('taskIndex' in x)));
ok('guide: bodies kept verbatim', l1 && l1.body.includes('**Step 2:** do more.'));

const blob = splitGuide('just some plain text with no headings at all', []);
ok('guide: heading-less paste becomes one section', blob.sections.length === 1, String(blob.sections.length));

const orphan = attachTaskIds([{ id: 's9', title: 'x', body: 'y', taskIndex: 40 }], ['a']);
ok('guide: unmatched taskIndex dropped', !('taskId' in orphan[0]) && !('taskIndex' in orphan[0]));

// ── 11. AI chat model + streaming helpers (1.4.0) ──
const aiChat = await load('src/lib/aiChat.ts');
const groq = await load('src/lib/groq.ts');

ok('ai: deriveTitle truncates long text', aiChat.deriveTitle('x'.repeat(80)).length <= 42, aiChat.deriveTitle('x'.repeat(80)));
ok('ai: deriveTitle empty → New chat', aiChat.deriveTitle('   ') === 'New chat');
ok('ai: sortChats pins first then recency', (() => {
  const now = Date.now();
  const a = { id: 'a', title: 'a', createdAt: now - 10, updatedAt: now, messages: [] };
  const b = { id: 'b', title: 'b', pinned: true, createdAt: now - 5, updatedAt: now - 1000, messages: [] };
  const c = { id: 'c', title: 'c', createdAt: now - 3, updatedAt: now - 5, messages: [] };
  return aiChat.sortChats([a, b, c]).map((x) => x.id).join(',') === 'b,a,c';
})());
ok('ai: filterChats matches title and message text', (() => {
  const chats = [
    { id: '1', title: 'Fiverr opener', createdAt: 1, updatedAt: 1, messages: [] },
    { id: '2', title: 'Other', createdAt: 1, updatedAt: 1, messages: [{ id: 'm', role: 'user', text: 'about the tracking sheet', ts: 1 }] },
  ];
  return aiChat.filterChats(chats, 'FIVERR').length === 1 && aiChat.filterChats(chats, 'tracking').length === 1 && aiChat.filterChats(chats, 'zzz').length === 0;
})());
ok('ai: stripForPersist removes images, keeps text', (() => {
  const out = aiChat.stripForPersist({
    activeId: 'c',
    chats: [{ id: 'c', title: 't', createdAt: 1, updatedAt: 1, messages: [{ id: 'm', role: 'user', text: 'hi', images: ['data:image/png;base64,x'], ts: 1 }] }],
  });
  return !('images' in out.chats[0].messages[0]) && out.chats[0].messages[0].text === 'hi';
})());
ok('ai: migrateLegacy builds one chat from old storage', (() => {
  const out = aiChat.migrateLegacy(JSON.stringify([
    { role: 'user', text: 'hello there' },
    { role: 'assistant', text: 'hi' },
  ]));
  return !!out && out.chats.length === 1 && out.chats[0].title === 'hello there' && out.chats[0].messages.length === 2;
})());
ok('ai: migrateLegacy rejects garbage', aiChat.migrateLegacy('not json') === null && aiChat.migrateLegacy(null) === null);

ok('groq: parseSseData parses data lines', (() => {
  const p = groq.parseSseData('data: {"choices":[{"delta":{"content":"hi"}}]}');
  return p !== null && Array.isArray(p.choices);
})());
ok('groq: parseSseData ignores [DONE] and blanks', groq.parseSseData('data: [DONE]') === null && groq.parseSseData('event: x') === null);
ok('groq: mergeToolDelta accumulates id/name/args', (() => {
  const acc = {};
  groq.mergeToolDelta(acc, { index: 0, id: 'call_1' });
  groq.mergeToolDelta(acc, { index: 0, function: { name: 'mark_task_done' } });
  groq.mergeToolDelta(acc, { index: 0, function: { arguments: '{"task' } });
  groq.mergeToolDelta(acc, { index: 0, function: { arguments: 'Id":"d01-t1"}' } });
  return acc[0].id === 'call_1' && acc[0].name === 'mark_task_done' && acc[0].args === '{"taskId":"d01-t1"}';
})());

// ── wave 2 (1.4.1): cross-device chat merge + document helpers ────────────
const aiSync = await load('src/lib/aiSync.ts');
const docText = await load('src/lib/docText.ts');
const mkChat = (id, updatedAt, title = 'local') => ({ id, title, pinned: false, createdAt: 0, updatedAt, messages: [] });

let mr = aiSync.mergeRemoteAiChats(
  [mkChat('a', 100)],
  [{ chatId: 'b', updatedAt: 50, title: 'remote', pinned: false, messages: [] }],
);
ok('merge adopts remote-only chat', mr.changed && mr.chats.length === 2 && mr.chats.some((c) => c.id === 'b'));

mr = aiSync.mergeRemoteAiChats(
  [mkChat('a', 100)],
  [{ chatId: 'a', updatedAt: 200, title: 'newer', pinned: false, messages: [] }],
);
ok('merge replaces when remote is newer', mr.changed && mr.chats.find((c) => c.id === 'a')?.title === 'newer');

mr = aiSync.mergeRemoteAiChats(
  [mkChat('a', 300)],
  [{ chatId: 'a', updatedAt: 200, title: 'older', pinned: false, messages: [] }],
);
ok('merge keeps local when local is newer', !mr.changed && mr.chats.find((c) => c.id === 'a')?.title === 'local');

mr = aiSync.mergeRemoteAiChats([mkChat('a', 100)], []);
ok('merge is a no-op on empty remote', !mr.changed && mr.chats.length === 1);

const stripChatForSync = aiChat.stripChatForSync ?? (await load('src/lib/aiChat.ts')).stripChatForSync;
const chatWithImage = {
  id: 'x', title: 'T', createdAt: 0, updatedAt: 1,
  messages: [{ id: 'm1', role: 'user', text: 'hi', ts: 1, images: ['data:image/png;base64,AAA'] }],
};
const strippedChat = stripChatForSync(chatWithImage);
ok('stripChatForSync drops images', !('images' in (strippedChat.messages[0] ?? {})));
ok('stripChatForSync keeps text', strippedChat.messages[0]?.text === 'hi');

ok('doc detect: PDF by name', docText.isDocFile({ name: 'REPORT.PDF', type: '' }));
ok('doc detect: csv by ext', docText.isDocFile({ name: 'rows.csv', type: '' }));
ok('doc detect: md by ext', docText.isDocFile({ name: 'notes.md', type: '' }));
ok('doc detect: not an image', !docText.isDocFile({ name: 'photo.png', type: 'image/png' }));
ok('doc detect: mime fallback', docText.isDocFile({ name: 'noext', type: 'text/plain' }));
ok('doc detect: rejects zip', !docText.isDocFile({ name: 'bundle.zip', type: 'application/zip' }));


// ── wave 3 (1.5.0): classifier, approvals, artifacts, plans ────────────────
const artifacts = await load('src/lib/artifacts.ts');
const plans = await load('src/lib/plans.ts');

ok('parseMode: strict json', artifacts.parseMode('{"mode":"action"}') === 'action');
ok('parseMode: chatty wrapper', artifacts.parseMode('Here you go: {"mode": "chat"} done') === 'chat');
ok('parseMode: word in quotes', artifacts.parseMode('the mode is "unclear" here') === 'unclear');
ok('parseMode: garbage → null', artifacts.parseMode('no mode here') === null);

ok('parseApproval: exact', artifacts.parseApproval('APPROVED p123').approved && artifacts.parseApproval('APPROVED p123').planId === 'p123');
ok('parseApproval: lowercase + spaces', artifacts.parseApproval('  approved Ab_c9 ').approved);
ok('parseApproval: plain yes is NOT approval', !artifacts.parseApproval('yes, do it').approved);
ok('parseApproval: APPROVED without id', !artifacts.parseApproval('APPROVED').approved);

const sample = 'Intro text\n\n```html\n<!doctype html><html><head><title>My Page</title></head><body>' + 'x'.repeat(80) + '</body></html>\n```\n```csv\nDay,Channel,Amount\nMon,Fiverr,10.00\nTue,Direct,20.00\nWed,Referral,30.00\n```\n```js\nconst a = 1; // stays inline\n```';
const arts = artifacts.extractArtifacts(sample);
ok('artifacts: html + csv found, js ignored', arts.length === 2 && arts[0].lang === 'html' && arts[1].lang === 'csv');
ok('artifacts: html title', arts[0].title === 'My Page');
ok('artifacts: csv title from header', arts[1].title === 'Day.csv');
ok('artifacts: tiny block skipped', artifacts.extractArtifacts('```csv\na,b\n```').length === 0);

// plans: stub localStorage for node
globalThis.localStorage = {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};
const pid = plans.newPlanId();
ok('plan id shape', /^p[a-z0-9]+$/.test(pid));
plans.addPlan({ id: pid, chatId: 'c1', summary: 'Delete old job', steps: ['1. Open Log', '2. Remove job'], createdAt: 1 });
ok('plan stored', plans.loadPlans().some((x) => x.id === pid));
const taken = plans.takePlan(pid);
ok('plan taken once', taken?.summary === 'Delete old job' && !plans.loadPlans().some((x) => x.id === pid));
ok('takePlan unknown id → null', plans.takePlan('pnope') === null);

// ── guide editing and copying ──
const ge = await load('src/lib/guideEdit.ts');
const gs = await load('src/lib/guideSplit.ts');
const base = [
  { id: 's1', title: 'TASK 1 · A', body: 'old', taskId: 'd05-t1' },
  { id: 'checklist', title: 'DAY 5 CHECKLIST', body: '- [ ] a' },
];
const up = ge.upsertTaskSection(base, 'd05-t2', 'TASK 2 · B', '## Part\nnew');
ok('new task guide goes before checklist', up[1].taskId === 'd05-t2' && up[2].id === 'checklist');
ok('headings are pushed down', up[1].body.startsWith('#### Part'));
ok('other sections untouched', up[0].body === 'old' && base.length === 2);
ok('existing task guide replaced', ge.upsertTaskSection(base, 'd05-t1', 'x', 'fresh')[0].body === 'fresh');
ok('composed markdown splits back the same', gs.splitGuide(ge.composeRaw('DAY 5', up)).sections.length === 3);
ok('read one task', ge.guideText(up, 'd05-t2').includes('new') && !ge.guideText(up, 'd05-t2').includes('old'));
ok('long read is cut', ge.guideText([{ id: 's1', title: 't', body: 'x'.repeat(9000) }]).length < 6200);
ok('word drops quotes and dots', ge.wordAt('tab "Outreach".', 7) === 'Outreach');
ok('word keeps web address', ge.wordAt('go to sheets.google.com.', 9) === 'sheets.google.com');
ok('space gives no word', ge.wordAt('a b', 1) === '');

const day1 = DAYS[0].tasks.map((t) => t.title);
const md = (await import('node:fs')).readFileSync('src/data/guideDay1.md', 'utf8');
const matched = gs.splitGuide(md, day1).sections.filter((x) => x.taskIndex !== undefined).length;
console.log(`  info Day 1: ${matched} of ${day1.length} tasks matched: ${day1.join(' | ')}`);

// ── read aloud text ──
const sp = await load('src/lib/speakable.ts');
ok('markdown is not spoken', sp.speakable('## Title\n**Bold** and `x` [here](http://a.b)') === 'Title Bold and x here');
ok('code blocks are skipped', sp.speakable('a\n```js\nlet q=1\n```') === 'a Code is in the chat.');
ok('long reply ends on a sentence', sp.speakable('One two. '.repeat(400)).endsWith('.'));

// ── situation and typing ──
const si = await load('src/lib/situation.ts');
const ty = await load('src/lib/typing.ts');
const input = {
  today: new Date(2026, 11, 21, 12), todayN: 1, selectedDay: 1, scenario: 'B', clearance: false,
  completion: { [DAYS[0].tasks[0].id]: { done: true } }, touches: [], money: [], rituals: [], evidenceSlotIds: [],
};
const now = si.situation(input);
ok('situation knows the day', now.includes('plan day 1 of 84'));
ok('situation shows done and open', now.includes('[DONE]') && now.includes('[open]'));
ok('situation shows the outreach floor', now.includes('0 of 3 floor'));
ok('other viewed day is listed', si.situation({ ...input, selectedDay: 2 }).includes('viewed day'));
const gatedDay = DAYS.find((d) => d.tasks.some((t) => t.gated));
ok('locked tasks are marked', si.taskLines(gatedDay.n, input).some((l) => l.includes('[LOCKED]')));
ok('typing moves forward', ty.nextLength(0, 'hello world') === 2);
ok('typing stops at the end', ty.nextLength(11, 'hello world') === 11);
ok('typing keeps characters whole', ty.nextLength(0, 'a😀b') === 3);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
