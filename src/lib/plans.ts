// High-risk action plans (wave 3, hybrid approval): the model proposes a plan
// with propose_action, the user approves by typing "APPROVED <plan_id>", and
// only then does the next turn execute it. Low-risk actions never touch this.

export type PendingPlan = {
  id: string;
  chatId: string;
  summary: string;
  steps: string[];
  createdAt: number;
};

const KEY = 'sc.ai.plans';
const MAX = 20;

export function loadPlans(): PendingPlan[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as PendingPlan[]) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function savePlans(list: PendingPlan[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX))); } catch { /* best-effort */ }
}

/** Create a plan id like `p1a2b3`. */
export function newPlanId(): string {
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function addPlan(plan: PendingPlan): void {
  const list = loadPlans().filter((p) => p.id !== plan.id);
  list.push(plan);
  savePlans(list);
}

/** Look up a plan for approval; removes it (one-shot). */
export function takePlan(id: string): PendingPlan | null {
  const list = loadPlans();
  const found = list.find((p) => p.id === id) ?? null;
  if (found) savePlans(list.filter((p) => p.id !== id));
  return found;
}
