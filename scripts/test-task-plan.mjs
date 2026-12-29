// Offline tests: task plans (proposal checks, evidence-backed progress, stop rules, continuity) and request analysis.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retrySource, sameTranscript } from '../src/lib/aiChat.ts';
import {
  applyStepUpdate, awaitingPlanFrom, activePlanFrom, buildProposal, chatEvidence, evidenceSince, matchesEvidence, MAX_PLAN_STEPS,
  planContextBlock, planningInstructions, PLAN_APPROVED_TEXT, PROPOSE_PLAN_TOOL, shouldStopForFailures, UPDATE_PLAN_STEP_TOOL,
} from '../src/lib/taskPlan.ts';
import { readRequest } from '../src/lib/requestAnalysis.ts';
import { parseMode } from '../src/lib/artifacts.ts';

const RESULTS = ['Read job "Install solar": status pending', 'Research: S1 Tariff notice dated 2026-11-02'];

function proposal(overrides = {}) {
  const built = buildProposal({
    goal: 'Mark the solar job as finished',
    steps: [
      { text: 'Read the job record', needs_approval: false },
      { text: 'Change the status to done', needs_approval: true },
    ],
    verified: [{ claim: 'The job is pending', evidence: 'status pending' }],
    assumptions: ['The customer has paid'],
    risks: ['Status change cannot be undone from chat'],
    ...overrides,
  }, RESULTS);
  assert.ok(!('error' in built), built.error);
  return { ...built.plan, id: 'plan-1', status: 'proposed' };
}

test('proposal keeps only claims that match a result in this chat', () => {
  const plan = proposal({
    verified: [
      { claim: 'The job is pending', evidence: 'status pending' },
      { claim: 'The tariff changed', evidence: 'a source the chat never saw' },
    ],
  });
  assert.deepEqual(plan.verified.map((v) => v.claim), ['The job is pending']);
  assert.ok(plan.assumptions.some((a) => a.includes('The tariff changed')), 'unsupported claim becomes an assumption');
  assert.ok(plan.assumptions.includes('The customer has paid'));
});

test('proposal needs a goal, at least one step, and at most the step limit', () => {
  assert.ok('error' in buildProposal({ goal: '', steps: [{ text: 'x' }] }, RESULTS));
  assert.ok('error' in buildProposal({ goal: 'g', steps: [] }, RESULTS));
  const many = Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, i) => ({ text: `step ${i}` }));
  assert.ok('error' in buildProposal({ goal: 'g', steps: many }, RESULTS));
});

test('needs_approval is read only from an explicit true', () => {
  const plan = proposal({ steps: [{ text: 'a', needs_approval: 'yes' }, { text: 'b', needs_approval: true }] });
  assert.deepEqual(plan.steps.map((s) => s.needsApproval), [false, true]);
});

test('a step is done only with evidence from this chat', () => {
  const plan = { ...proposal(), status: 'approved' };
  const refused = applyStepUpdate(plan, { step: 1, status: 'done', evidence: 'status done' }, RESULTS);
  assert.ok('refused' in refused, 'fabricated evidence is refused');
  assert.equal(plan.steps[0].status, 'pending', 'the plan is unchanged after a refusal');
  const ok = applyStepUpdate(plan, { step: 1, status: 'done', evidence: 'status pending' }, RESULTS);
  assert.ok(!('refused' in ok));
  assert.equal(ok.plan.steps[0].status, 'done');
  assert.equal(ok.plan.status, 'active', 'approved plan becomes active on the first update');
});

test('a short or empty evidence claim never matches', () => {
  assert.equal(matchesEvidence(RESULTS, ''), false);
  assert.equal(matchesEvidence(RESULTS, 'pen'), false);
  assert.equal(matchesEvidence(RESULTS, 'Status   PENDING'), true, 'matching ignores case and extra spaces');
});

test('blocked and failed steps need a reason and are stored with it', () => {
  const plan = { ...proposal(), status: 'approved' };
  assert.ok('refused' in applyStepUpdate(plan, { step: 2, status: 'failed' }, RESULTS));
  const blocked = applyStepUpdate(plan, { step: 2, status: 'blocked', reason: 'The page needs a login' }, RESULTS);
  assert.equal(blocked.plan.steps[1].status, 'blocked');
  assert.equal(blocked.plan.steps[1].reason, 'The page needs a login');
});

test('out-of-range steps and unknown statuses are refused', () => {
  const plan = { ...proposal(), status: 'approved' };
  assert.ok('refused' in applyStepUpdate(plan, { step: 0, status: 'done', evidence: 'status pending' }, RESULTS));
  assert.ok('refused' in applyStepUpdate(plan, { step: 9, status: 'done', evidence: 'status pending' }, RESULTS));
  assert.ok('refused' in applyStepUpdate(plan, { step: 1, status: 'maybe' }, RESULTS));
});

test('finishing every step marks the plan finished', () => {
  let plan = { ...proposal(), status: 'approved' };
  plan = applyStepUpdate(plan, { step: 1, status: 'done', evidence: 'status pending' }, RESULTS).plan;
  plan = applyStepUpdate(plan, { step: 2, status: 'done', evidence: 'Research: S1' }, RESULTS).plan;
  assert.equal(plan.status, 'finished');
});

test('two failed steps stop the plan so the same approach is not retried', () => {
  let plan = { ...proposal(), status: 'approved' };
  plan = applyStepUpdate(plan, { step: 1, status: 'failed', reason: 'button missing' }, RESULTS).plan;
  assert.equal(shouldStopForFailures(plan), false);
  plan = applyStepUpdate(plan, { step: 2, status: 'failed', reason: 'page moved' }, RESULTS).plan;
  assert.equal(shouldStopForFailures(plan), true);
});

test('the approved plan is the one the user can continue; a rejected or superseded plan is not', () => {
  const base = { id: 'm1', role: 'assistant', text: 'x', ts: 1 };
  const plan = proposal();
  const awaiting = [{ ...base, plan }];
  assert.equal(awaitingPlanFrom(awaiting)?.plan.id, 'plan-1');
  assert.equal(activePlanFrom(awaiting), null, 'a proposal is not yet being followed');
  const approved = [{ ...base, plan: { ...plan, status: 'approved' } }];
  assert.equal(activePlanFrom(approved)?.id, 'plan-1');
  assert.equal(activePlanFrom([{ ...base, plan: { ...plan, status: 'rejected' } }]), null);
  assert.equal(awaitingPlanFrom([{ ...base, plan: { ...plan, status: 'superseded' } }]), null);
});

test('evidence since a plan includes only successful results after it', () => {
  const plan = proposal();
  const messages = [
    { id: 'old', role: 'assistant', text: '', ts: 1, chips: [{ label: 'Before', ok: true, detail: 'ignored' }] },
    { id: 'm1', role: 'assistant', text: '', ts: 2, plan: { ...plan, status: 'approved' }, chips: [{ label: 'Read job', ok: true, detail: 'status pending' }, { label: 'Failed read', ok: false }] },
  ];
  const found = evidenceSince(messages, plan.id);
  assert.deepEqual(found, ['Read job: status pending']);
});

test('the plan context block states the goal, each step, and the rule not to skip ahead', () => {
  let plan = { ...proposal(), status: 'approved' };
  plan = applyStepUpdate(plan, { step: 1, status: 'done', evidence: 'status pending' }, RESULTS).plan;
  const block = planContextBlock(plan);
  assert.match(block, /Goal: Mark the solar job as finished/);
  assert.match(block, /1\. \[done, evidence: "status pending"\] Read the job record/);
  assert.match(block, /2\. \[pending\] Change the status to done \(needs approval\)/);
  assert.match(block, /Do not change the goal or add steps/);
});

test('planning instructions ask for missing details first and never allow claimed progress', () => {
  const asking = planningInstructions(['Which job?']);
  assert.match(asking, /Which job\?/);
  assert.match(asking, /do not call propose_plan yet/);
  assert.match(planningInstructions([]), /ask one focused question/);
  assert.match(planningInstructions([]), /Nothing can be changed in this reply/);
});

test('the plan tools are named and the approval text is fixed', () => {
  assert.equal(PROPOSE_PLAN_TOOL.function.name, 'propose_plan');
  assert.equal(UPDATE_PLAN_STEP_TOOL.function.name, 'update_plan_step');
  assert.equal(PLAN_APPROVED_TEXT, 'Approved. Carry out the plan.');
});

test('request analysis reads complexity and missing details and keeps mode', () => {
  const full = readRequest('{"mode":"action","complexity":"complex","missing":["Which job?","","Which date?","Which amount?","Extra?"]}');
  assert.equal(full.mode, 'action');
  assert.equal(full.complexity, 'complex');
  assert.deepEqual(full.missing, ['Which job?', 'Which date?', 'Which amount?']);
  assert.equal(readRequest('{"mode":"answer"}').complexity, 'simple');
  assert.deepEqual(readRequest('{"mode":"answer"}').missing, []);
});

test('request analysis rejects wrapped or unknown-key replies, and unknown modes', () => {
  assert.equal(readRequest('Result: {"mode":"action","complexity":"complex","missing":[]} done'), null, 'wrapped text is malformed');
  assert.equal(readRequest('{"mode":"action","complexity":"complex","missing":[],"reason":"x"}'), null, 'unknown key is malformed');
  assert.equal(readRequest('{"mode":"delete_everything"}'), null);
  assert.equal(readRequest('not json at all'), null);
  assert.equal(readRequest('{"mode":"answer"'), null, 'truncated JSON is not a mode');
});

test('request analysis falls back to the strict mode parser for the same input the app accepted before', () => {
  assert.equal(parseMode('{"mode":"action"}', true), 'action');
  assert.equal(readRequest('{"mode":"unclear"}').mode, 'unclear');
  assert.equal(readRequest('Do not choose "action"'), null, 'a word in text is not a mode');
});

test('transcript comparison notices a plan change, so a late reply cannot roll back an approval', () => {
  const plan = proposal();
  const expected = [{ id: 'm1', role: 'assistant', text: 'x', ts: 1, plan: { ...plan, status: 'proposed' } }];
  const changed = [{ ...expected[0], plan: { ...plan, status: 'approved' } }];
  assert.equal(sameTranscript(changed, expected), false);
  assert.equal(sameTranscript(expected, expected), true);
});

test('a reply that carries a plan is not offered a plain retry', () => {
  const messages = [
    { id: 'u1', role: 'user', text: 'Please fix my money entries', ts: 1 },
    { id: 'm1', role: 'assistant', text: 'Here is the plan', ts: 2, plan: { ...proposal() } },
  ];
  assert.equal(retrySource(messages), null);
});

test('a proposal can cite a result recorded earlier in the chat', () => {
  const messages = [{ id: 'a1', role: 'assistant', text: '', ts: 1, chips: [{ label: 'Research', ok: true, detail: 'S1 Tariff notice dated 2026-11-02' }, { label: 'Lost', ok: false }] }];
  const found = chatEvidence(messages);
  assert.deepEqual(found, ['Research: S1 Tariff notice dated 2026-11-02']);
  const built = buildProposal({ goal: 'Update tariff', steps: [{ text: 'Apply tariff' }], verified: [{ claim: 'Notice is dated 2026', evidence: 'dated 2026-11-02' }] }, found);
  assert.equal(built.plan.verified.length, 1);
});
