// Task plans for complex requests. A plan is proposed before any change is made, approved or rejected by the user,
// and then followed. Progress is recorded only from results that really happened in this chat.
//
// Approval of a plan does not approve changes: each app change and consequential browser action still goes
// through its own approval. A plan only decides what Thiã is working toward.
import type { AiMsg } from './aiChat';

export type PlanStepStatus = 'pending' | 'done' | 'blocked' | 'failed';
export type PlanStatus = 'proposed' | 'approved' | 'active' | 'finished' | 'stopped' | 'rejected' | 'superseded';

export interface PlanStep {
  text: string;
  needsApproval: boolean;
  status: PlanStepStatus;
  /** The result label (and detail) that supports a done step, quoted from this chat's results. */
  evidence?: string;
  /** Why a step is blocked or failed. */
  reason?: string;
}

export interface VerifiedClaim { claim: string; evidence: string }

export interface TaskPlan {
  id: string;
  goal: string;
  steps: PlanStep[];
  /** Facts the proposal checked, each tied to a result from this chat. */
  verified: VerifiedClaim[];
  /** Facts not checked, or not supported by a result. Shown to the user, never presented as verified. */
  assumptions: string[];
  risks: string[];
  status: PlanStatus;
  note?: string;
}

export const MAX_PLAN_STEPS = 8;
export const MAX_STEP_CHARS = 160;
export const MAX_LIST_ITEMS = 6;
export const MAX_ITEM_CHARS = 200;
/** A plan that has two failed steps stops, so Thiã does not keep trying the same approach. */
export const FAILED_STEP_LIMIT = 2;

export const PROPOSE_PLAN_TOOL = {
  type: 'function' as const,
  function: {
    name: 'propose_plan',
    description: 'Propose the plan for a complex request, for the user to approve before any change. Call it once, after checking what you need. Do not change anything in this reply.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The outcome the user wants, in one sentence.' },
        steps: {
          type: 'array',
          description: `The steps in order, up to ${MAX_PLAN_STEPS}.`,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              needs_approval: { type: 'boolean', description: 'True when the step changes the app or a consequential browser control.' },
            },
            required: ['text'],
          },
        },
        verified: {
          type: 'array',
          description: 'Facts you checked. evidence must quote a result label from this reply or the chat.',
          items: { type: 'object', properties: { claim: { type: 'string' }, evidence: { type: 'string' } }, required: ['claim', 'evidence'] },
        },
        assumptions: { type: 'array', items: { type: 'string' }, description: 'Facts you did not check.' },
        risks: { type: 'array', items: { type: 'string' } },
      },
      required: ['goal', 'steps'],
    },
  },
};

export const UPDATE_PLAN_STEP_TOOL = {
  type: 'function' as const,
  function: {
    name: 'update_plan_step',
    description: 'Record the result of one step of the approved plan. Mark done only with evidence: the exact result label from a successful tool result.',
    parameters: {
      type: 'object',
      properties: {
        step: { type: 'integer', description: 'The step number from the plan, starting at 1.' },
        status: { type: 'string', enum: ['done', 'blocked', 'failed'] },
        evidence: { type: 'string', description: 'For done: the result label that shows the step happened.' },
        reason: { type: 'string', description: 'For blocked or failed: what stopped it.' },
      },
      required: ['step', 'status'],
    },
  },
};

export const PLAN_TOOL_NAMES: ReadonlySet<string> = new Set([PROPOSE_PLAN_TOOL.function.name, UPDATE_PLAN_STEP_TOOL.function.name]);

const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

const norm = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether a claimed result is one that really happened in this chat. Short or empty claims never match. */
export function matchesEvidence(results: readonly string[], claimed: string): boolean {
  const needle = norm(claimed);
  if (needle.length < 4) return false;
  return results.some((result) => norm(result).includes(needle));
}

export interface ProposalInput {
  goal: unknown;
  steps: unknown;
  verified?: unknown;
  assumptions?: unknown;
  risks?: unknown;
}

/** Check a proposal and keep only what the chat supports. A claim without matching evidence becomes an assumption. */
export function buildProposal(args: ProposalInput, results: readonly string[]): { plan: Omit<TaskPlan, 'id' | 'status'> } | { error: string } {
  const goal = clean(args.goal, MAX_ITEM_CHARS);
  if (!goal) return { error: 'The plan needs a goal in one sentence.' };
  const rawSteps = Array.isArray(args.steps) ? args.steps : [];
  const steps: PlanStep[] = [];
  for (const raw of rawSteps) {
    const text = typeof raw === 'string' ? clean(raw, MAX_STEP_CHARS) : clean((raw as { text?: unknown })?.text, MAX_STEP_CHARS);
    if (!text) continue;
    steps.push({
      text,
      needsApproval: typeof raw === 'object' && raw !== null && (raw as { needs_approval?: unknown }).needs_approval === true,
      status: 'pending',
    });
  }
  if (steps.length === 0) return { error: 'The plan needs at least one step.' };
  if (steps.length > MAX_PLAN_STEPS) return { error: `A plan can have up to ${MAX_PLAN_STEPS} steps. Combine some of them.` };

  const verified: VerifiedClaim[] = [];
  const assumptions: string[] = [];
  const claims = Array.isArray(args.verified) ? args.verified : [];
  for (const raw of claims) {
    const claim = clean((raw as { claim?: unknown })?.claim, MAX_ITEM_CHARS);
    const evidence = clean((raw as { evidence?: unknown })?.evidence, MAX_ITEM_CHARS);
    if (!claim) continue;
    if (evidence && matchesEvidence(results, evidence)) verified.push({ claim, evidence });
    else assumptions.push(`Not verified in this chat: ${claim}`);
  }
  for (const item of Array.isArray(args.assumptions) ? args.assumptions : []) {
    const text = clean(item, MAX_ITEM_CHARS);
    if (text) assumptions.push(text);
  }
  const risks = (Array.isArray(args.risks) ? args.risks : []).map((item) => clean(item, MAX_ITEM_CHARS)).filter(Boolean);

  return {
    plan: {
      goal,
      steps,
      verified: verified.slice(0, MAX_LIST_ITEMS),
      assumptions: assumptions.slice(0, MAX_LIST_ITEMS),
      risks: risks.slice(0, MAX_LIST_ITEMS),
    },
  };
}

export interface StepUpdate { step: unknown; status: unknown; evidence?: unknown; reason?: unknown }

/**
 * Apply one step update. "done" needs evidence that matches a result of this chat. "blocked" and "failed" need a reason.
 * Returns the new plan, or the reason the update was refused (the plan is then unchanged).
 */
export function applyStepUpdate(plan: TaskPlan, update: StepUpdate, results: readonly string[]): { plan: TaskPlan; message: string } | { refused: string } {
  const index = typeof update.step === 'number' && Number.isInteger(update.step) ? update.step - 1 : -1;
  const step = plan.steps[index];
  if (!step) return { refused: `There is no step ${String(update.step)} in the plan. Steps run from 1 to ${plan.steps.length}.` };
  if (update.status === 'done') {
    const evidence = clean(update.evidence, MAX_ITEM_CHARS);
    if (!matchesEvidence(results, evidence)) {
      return { refused: 'No successful result in this chat matches that evidence. The step stays pending. Check the result and use its exact label.' };
    }
    const steps = plan.steps.map((s, i) => (i === index ? { ...s, status: 'done' as const, evidence, reason: undefined } : s));
    return { plan: withSteps(plan, steps), message: `Step ${index + 1} is done (evidence: ${evidence}).` };
  }
  if (update.status === 'blocked' || update.status === 'failed') {
    const reason = clean(update.reason, MAX_ITEM_CHARS);
    if (!reason) return { refused: `Say why step ${index + 1} is ${update.status}.` };
    const steps = plan.steps.map((s, i) => (i === index ? { ...s, status: update.status as 'blocked' | 'failed', reason, evidence: undefined } : s));
    return { plan: withSteps(plan, steps), message: `Step ${index + 1} is ${update.status}: ${reason}` };
  }
  return { refused: 'The status must be done, blocked, or failed.' };
}

function withSteps(plan: TaskPlan, steps: PlanStep[]): TaskPlan {
  const finished = steps.every((s) => s.status === 'done');
  const status: PlanStatus = finished ? 'finished' : plan.status === 'approved' ? 'active' : plan.status;
  return { ...plan, steps, status };
}

export function failedStepCount(plan: TaskPlan): number {
  return plan.steps.filter((s) => s.status === 'failed').length;
}

/** Stop after repeated failures, so the same approach is not tried again and again. */
export function shouldStopForFailures(plan: TaskPlan): boolean {
  return failedStepCount(plan) >= FAILED_STEP_LIMIT;
}

export function planProgress(plan: TaskPlan): { done: number; total: number; remaining: string[] } {
  const remaining = plan.steps.filter((s) => s.status !== 'done').map((s, i) => `${plan.steps.indexOf(s) + 1}. ${s.text}`);
  return { done: plan.steps.length - remaining.length, total: plan.steps.length, remaining };
}

/** A system-prompt section for the active plan. It is kept apart from the conversation text. */
export function planContextBlock(plan: TaskPlan): string {
  const lines = plan.steps.map((s, i) => {
    const state = s.status === 'done' ? `done${s.evidence ? `, evidence: "${s.evidence}"` : ''}`
      : s.status === 'pending' ? 'pending'
        : `${s.status}${s.reason ? `: ${s.reason}` : ''}`;
    return `${i + 1}. [${state}] ${s.text}${s.needsApproval ? ' (needs approval)' : ''}`;
  });
  return [
    'Task plan the user approved (keep to this goal; steps are numbered):',
    `Goal: ${plan.goal}`,
    ...lines,
    'Rules: work through the steps in order. Mark a step done with update_plan_step only after a tool result in this chat supports it. If a step cannot be done, mark it blocked or failed with the reason, and try one alternative that serves the same goal, or stop and say what remains. Do not change the goal or add steps: that needs a new plan the user approves.',
  ].join('\n');
}

/** The plan a new message continues: the latest one the user approved and that is still open. */
export function activePlanFrom(messages: readonly AiMsg[]): TaskPlan | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const plan = messages[i].plan;
    if (plan) return plan.status === 'approved' || plan.status === 'active' ? plan : null;
  }
  return null;
}

/** The latest proposal still waiting for the user, if no later plan has replaced it. */
export function awaitingPlanFrom(messages: readonly AiMsg[]): { messageId: string; plan: TaskPlan } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const plan = messages[i].plan;
    if (plan) return plan.status === 'proposed' ? { messageId: messages[i].id, plan } : null;
  }
  return null;
}

/** Labels of the successful results recorded in this chat since the plan was approved, so later replies can verify steps. */
export function evidenceSince(messages: readonly AiMsg[], planId: string): string[] {
  const start = messages.findIndex((m) => m.plan?.id === planId);
  if (start < 0) return [];
  const out: string[] = [];
  for (const message of messages.slice(start)) {
    for (const chip of message.chips ?? []) {
      if (chip.ok) out.push(chip.detail ? `${chip.label}: ${chip.detail}` : chip.label);
    }
  }
  return out;
}

/** Successful results recorded anywhere in this chat, so a proposal can cite a fact checked in an earlier reply. */
export function chatEvidence(messages: readonly AiMsg[]): string[] {
  return messages.flatMap((m) => (m.chips ?? []).filter((c) => c.ok).map((c) => (c.detail ? `${c.label}: ${c.detail}` : c.label)));
}

/** The message the Approve button sends. Only the app writes it, so the runner can tell an approval from typed text. */
export const PLAN_APPROVED_TEXT = 'Approved. Carry out the plan.';

/** Added to the system prompt for a planning reply. Nothing can change in this reply; the plan waits for approval. */
export function planningInstructions(missing: readonly string[]): string {
  const ask = missing.length
    ? `Essential details are missing: ${missing.join('; ')}. Ask these questions in your reply and do not call propose_plan yet.`
    : 'If the request is still unclear after you checked the facts, ask one focused question instead of proposing a plan.';
  return [
    'Planning reply. Nothing can be changed in this reply: app changes and browser actions are not available here.',
    'Before you plan, check what you need with the read tools and research tools available (for example, look up the record, or read the page). Do not assume facts you have not checked.',
    ask,
    `When you have checked the facts, call propose_plan once with a goal, up to ${MAX_PLAN_STEPS} short steps, the facts you verified (each with evidence quoted from a tool result in this chat), the assumptions you did not check, and the risks. Mark a step needs_approval when it changes the app or a consequential browser control. Do not claim a step is done.`,
  ].join('\n');
}
