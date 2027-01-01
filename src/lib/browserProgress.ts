// Task progress for a browser run: the plan, which steps tool evidence has verified, what unexpected things
// happened, and how many browser steps in a row failed. Everything here comes from tool results. Nothing is
// estimated, and no percentage is invented. The ledger is saved as one chip on the reply, so a retry can
// rebuild it and continue from the last verified step instead of starting again.

export interface PlanStep {
  text: string;
  done: boolean;
  /** The successful browser step that verified this step, quoted from its tool result label. */
  evidence?: string;
}

export interface LedgerState {
  plan: PlanStep[];
  events: string[];
  failStreak: number;
  lastVerified?: { url: string; title: string; label: string };
}

export const LEDGER_DETAIL_PREFIX = '{"ledger":';
export const MAX_PLAN_STEPS = 8;
export const MAX_PLAN_STEP_LENGTH = 160;
/** A browser task stops after this many failed browser steps in a row. The model must not keep guessing. */
export const FAIL_LIMIT = 4;
const MAX_EVENTS = 6;

export interface PageChange {
  changed: boolean;
  urlChanged: boolean;
  from?: string;
  to?: string;
  dialogOpened: string | null;
  dialogClosed: boolean;
  textChanged: boolean;
  settled: boolean;
}

export interface ObservedResult {
  /** A short instruction for the model about what the page did after this step. */
  note: string;
  /** Recorded in the ledger when something unexpected happened. */
  event?: string;
  /** Set when the step did not achieve what it was for. The step then counts as failed. */
  failure?: string;
}

/** Turns what a browser action changed into a note for the model, and a failure when the page did not load. */
export function observeBrowserResult(input: { change?: PageChange | null; httpStatus?: number | null }): ObservedResult {
  const { change, httpStatus } = input;
  if (typeof httpStatus === 'number' && httpStatus >= 400) {
    return {
      note: 'The page returned an error. It is not the page the task needs. Report this, or try again later; do not treat the step as done.',
      failure: `Page did not load (HTTP ${httpStatus})`,
      event: `HTTP ${httpStatus} error`,
    };
  }
  if (!change) return { note: '' };
  if (change.urlChanged) {
    return {
      note: `The page moved from ${change.from ?? 'the previous address'} to ${change.to ?? 'a new address'}. If that was not part of the plan, use browser_go_back.`,
      event: `Opened ${change.to ?? 'another page'}`,
    };
  }
  if (change.dialogOpened) {
    return {
      note: `A dialog opened: "${change.dialogOpened}". If the task does not need it, close it with browser_dismiss_dialog. Otherwise continue with it.`,
      event: `Dialog opened: ${change.dialogOpened}`,
    };
  }
  if (!change.settled) return { note: 'The page is still changing. Inspect again before acting on it.' };
  if (change.dialogClosed) return { note: 'The dialog closed.' };
  if (!change.changed) return { note: 'No visible change after this step. Do not assume it worked: inspect again and check the result before you report success.' };
  if (change.textChanged) return { note: 'The page content changed.' };
  return { note: '' };
}

/**
 * A retried reply may continue a browser task only when it has saved browser progress, is an action turn, and
 * app control is on. App writes are never resumed: the retry stays read-only for them.
 */
export function canResumeBrowser(input: { hasSavedProgress: boolean; mode: string; controlOn: boolean }): boolean {
  return input.hasSavedProgress && input.mode === 'action' && input.controlOn;
}

const trimText = (value: unknown, max: number) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

export class BrowserProgress {
  private state: LedgerState;
  /** A successful browser step happened since the last completed step. Completing a step needs one. */
  private okSinceStep = false;
  private lastOkLabel = '';
  /** Set when the ledger changed, so the runner saves it once. */
  dirty = false;

  constructor(state?: LedgerState) {
    this.state = state ?? { plan: [], events: [], failStreak: 0 };
  }

  /** Rebuilds the ledger from the chips of an interrupted reply. The last ledger chip wins. */
  static fromChips(chips: ReadonlyArray<{ detail?: string }>): BrowserProgress {
    for (let i = chips.length - 1; i >= 0; i--) {
      const detail = chips[i].detail;
      if (!detail?.startsWith(LEDGER_DETAIL_PREFIX)) continue;
      try {
        const parsed = JSON.parse(detail).ledger as LedgerState;
        return new BrowserProgress({
          plan: Array.isArray(parsed.plan) ? parsed.plan.filter((s) => typeof s?.text === 'string').map((s) => ({ text: s.text, done: Boolean(s.done), evidence: s.evidence })) : [],
          events: Array.isArray(parsed.events) ? parsed.events.filter((e) => typeof e === 'string').slice(-MAX_EVENTS) : [],
          failStreak: Number.isInteger(parsed.failStreak) ? parsed.failStreak : 0,
          lastVerified: parsed.lastVerified,
        });
      } catch {
        return new BrowserProgress();
      }
    }
    return new BrowserProgress();
  }

  /** The last page a successful step verified, or null. Read-only, for the context of a later reply. */
  get checkpoint(): { url: string; title: string; label: string } | null {
    const verified = this.state.lastVerified;
    return verified ? { url: verified.url, title: verified.title, label: verified.label } : null;
  }

  get hasLedger(): boolean {
    return this.state.plan.length > 0 || this.state.events.length > 0 || this.state.failStreak > 0 || Boolean(this.state.lastVerified);
  }

  /** Records a plan. Replaces an earlier plan. Steps are short, and the plan is capped. */
  setPlan(steps: unknown): { ok: boolean; message: string } {
    if (!Array.isArray(steps)) return { ok: false, message: 'Give the plan as a list of short steps.' };
    const texts = steps.map((s) => trimText(s, MAX_PLAN_STEP_LENGTH)).filter(Boolean);
    if (texts.length === 0) return { ok: false, message: 'Give at least one step.' };
    if (texts.length > MAX_PLAN_STEPS) return { ok: false, message: `Use at most ${MAX_PLAN_STEPS} steps. Group smaller steps together.` };
    this.state.plan = texts.map((text) => ({ text, done: false }));
    this.dirty = true;
    return { ok: true, message: `Plan recorded with ${texts.length} step${texts.length === 1 ? '' : 's'}.` };
  }

  /** Marks a step verified. Needs a successful browser step since the last completion, so progress comes from evidence. */
  completeStep(step: unknown): { ok: boolean; message: string } {
    if (this.state.plan.length === 0) return { ok: false, message: 'Record a plan with browser_set_plan first.' };
    const index = Number(step);
    if (!Number.isInteger(index) || index < 1 || index > this.state.plan.length) {
      return { ok: false, message: `Choose a step from 1 to ${this.state.plan.length}.` };
    }
    const item = this.state.plan[index - 1];
    if (item.done) return { ok: false, message: `Step ${index} is already verified.` };
    if (!this.okSinceStep) return { ok: false, message: 'Step not verified: no browser step has succeeded since the last verified step. Inspect the page and check the result first.' };
    item.done = true;
    item.evidence = this.lastOkLabel;
    this.okSinceStep = false;
    this.dirty = true;
    return { ok: true, message: `Step ${index} verified by: ${item.evidence}` };
  }

  /** Set once too many browser steps failed in a row. The run must stop and say so. */
  get stopReason(): string {
    return this.state.failStreak >= FAIL_LIMIT ? `${this.state.failStreak} browser steps in a row did not work.` : '';
  }

  /** Records one browser step as the tool layer saw it. A success is evidence for the next verified step. */
  recordBrowser(ok: boolean, label: string, event?: string): void {
    if (event) this.noteEvent(event);
    this.dirty = true;
    if (ok) {
      this.state.failStreak = 0;
      this.okSinceStep = true;
      this.lastOkLabel = trimText(label, 160);
      return;
    }
    this.state.failStreak += 1;
  }

  /** Remembers the page after a verified step, so a retry knows where the task was. */
  setVerifiedPage(url: string, title: string): void {
    this.state.lastVerified = { url: trimText(url, 300), title: trimText(title, 120), label: this.lastOkLabel };
    this.dirty = true;
  }

  noteEvent(text: string): void {
    const event = trimText(text, 160);
    if (!event) return;
    this.state.events = [...this.state.events, event].slice(-MAX_EVENTS);
    this.dirty = true;
  }

  /** The ledger as a chip, saved on the reply so a retry can rebuild it. */
  toChip(): { label: string; ok: true; detail: string } {
    const total = this.state.plan.length;
    const done = this.state.plan.filter((s) => s.done).length;
    const label = total > 0 ? `Progress: ${done} of ${total} steps verified` : 'Progress: browser steps recorded';
    return { label, ok: true, detail: JSON.stringify({ ledger: this.state }) };
  }

  /** Text for the model each round: what is verified, what is pending, and what to do next. Only tool evidence. */
  render(): string {
    if (!this.hasLedger) return '';
    const lines = ['Task progress, from recorded tool results (not estimates):'];
    if (this.state.plan.length) {
      lines.push('Plan:');
      this.state.plan.forEach((step, i) => {
        lines.push(step.done ? `${i + 1}. [verified: ${step.evidence ?? 'tool result'}] ${step.text}` : `${i + 1}. [pending] ${step.text}`);
      });
      const next = this.state.plan.findIndex((s) => !s.done);
      lines.push(next >= 0 ? `Continue from step ${next + 1}. Do not repeat verified steps.` : 'Every step is verified. Check the final page once, then reply starting with DONE.');
    } else {
      lines.push('No plan recorded. For a task with several steps, record one with browser_set_plan.');
    }
    if (this.state.lastVerified) lines.push(`Last verified page: ${this.state.lastVerified.title || 'untitled'} at ${this.state.lastVerified.url}`);
    if (this.state.events.length) lines.push(`Unexpected events so far: ${this.state.events.join('; ')}`);
    if (this.state.failStreak > 0) lines.push(`Browser steps failing in a row: ${this.state.failStreak} of ${FAIL_LIMIT}.`);
    return lines.join('\n');
  }
}
