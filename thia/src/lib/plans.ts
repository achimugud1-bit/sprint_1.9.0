// An approval is one app-generated operation, not a model-authored instruction.
export const APPROVAL_TOOLS = ['delete_entry', 'update_money', 'update_touch', 'save_guide', 'delete_guide'] as const;
export type ApprovalTool = (typeof APPROVAL_TOOLS)[number];
export type JsonScalar = string | number | boolean | null;

export type PlanOperation = {
  name: ApprovalTool;
  args: Record<string, JsonScalar>;
  updatedAt: number | null;
  snapshot: string;
};

export type PendingPlan = {
  id: string;
  chatId: string;
  summary: string;
  steps: string[];
  createdAt: number;
  operation?: PlanOperation; // Older text-only plans remain readable, not executable.
};

const KEY = 'sc.ai.plans';
const MAX = 20;
const takenForApproval = new WeakSet<PendingPlan>();

export function isApprovalTool(name: string): name is ApprovalTool {
  return APPROVAL_TOOLS.some((tool) => tool === name);
}

export function isJsonScalar(value: unknown): value is JsonScalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value));
}

function isPendingPlan(value: unknown): value is PendingPlan {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<PendingPlan>;
  if (typeof p.id !== 'string' || !p.id || typeof p.chatId !== 'string' || !p.chatId.trim() ||
      typeof p.summary !== 'string' || !Array.isArray(p.steps) || !p.steps.every((s) => typeof s === 'string') ||
      !Number.isFinite(p.createdAt)) return false;
  const op = p.operation;
  return op === undefined || (!!op && isApprovalTool(op.name) &&
    (op.updatedAt === null || Number.isFinite(op.updatedAt)) && typeof op.snapshot === 'string' &&
    !!op.args && typeof op.args === 'object' && !Array.isArray(op.args) && Object.values(op.args).every(isJsonScalar));
}

export function loadPlans(): PendingPlan[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(isPendingPlan) : [];
  } catch { return []; }
}

function savePlans(list: PendingPlan[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    return true;
  } catch { return false; }
}

/** Create a plan id like `p1a2b3`. */
export function newPlanId(): string {
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function addPlan(plan: PendingPlan): boolean {
  return isPendingPlan(plan) && savePlans([...loadPlans().filter((p) => p.id !== plan.id), plan]);
}

/** Remove a plan before execution. Only taking a typed plan in its own chat can authorize it. */
export function takePlan(id: string, chatId?: string): PendingPlan | null {
  const list = loadPlans();
  const found = list.find((p) => p.id === id && (chatId === undefined || p.chatId === chatId));
  if (!found || !savePlans(list.filter((p) => p !== found))) return null;
  if (chatId && found.operation) {
    Object.freeze(found.operation.args);
    Object.freeze(found.operation);
    Object.freeze(found.steps);
    Object.freeze(found);
    takenForApproval.add(found);
  }
  return found;
}

/** The exact object returned by a scoped take may be used for one attempt, even if that attempt fails. */
export function consumePlanApproval(plan: PendingPlan): boolean {
  return takenForApproval.delete(plan);
}
