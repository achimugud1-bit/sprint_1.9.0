import { planProgress, type TaskPlan } from '../lib/taskPlan';

interface Props {
  plan: TaskPlan;
  busy: boolean;
  onApprove: () => void;
  onChanges: () => void;
  onReject: () => void;
  onStop: () => void;
}

const STATUS_NOTE: Partial<Record<TaskPlan['status'], string>> = {
  approved: 'Approved. Thiã is starting the first step.',
  active: 'In progress.',
  finished: 'All steps are done.',
  stopped: 'Stopped.',
  rejected: 'Not approved. Nothing was changed.',
  superseded: 'Replaced by a newer plan.',
};

/** A plan for a complex request. Nothing in it runs until the user approves; each change still needs its own approval. */
export default function TaskPlanCard({ plan, busy, onApprove, onChanges, onReject, onStop }: Props) {
  const progress = planProgress(plan);
  const waiting = plan.status === 'proposed';
  const running = plan.status === 'approved' || plan.status === 'active';
  return (
    <section className="card mt-3" aria-label="Task plan">
      <p className="text-xs text-muted">{waiting ? 'Plan for your review' : 'Plan'}</p>
      <strong>{plan.goal}</strong>
      <ol className="list-decimal pl-5 mt-2 space-y-1">
        {plan.steps.map((step, j) => (
          <li key={j}>
            <span>{step.text}</span>
            {step.needsApproval && <span className="text-xs text-muted"> (needs your approval)</span>}
            {step.status !== 'pending' && (
              <span className="block text-xs text-muted">
                {step.status === 'done' ? `Done${step.evidence ? ` (${step.evidence})` : ''}`
                  : step.status === 'blocked' ? `Blocked: ${step.reason ?? ''}`
                    : `Failed: ${step.reason ?? ''}`}
              </span>
            )}
          </li>
        ))}
      </ol>
      {plan.verified.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-semibold">Checked in this chat</p>
          <ul className="list-disc pl-5 text-sm">{plan.verified.map((v, j) => <li key={j}>{v.claim}</li>)}</ul>
        </div>
      )}
      {plan.assumptions.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-semibold">Not checked</p>
          <ul className="list-disc pl-5 text-sm">{plan.assumptions.map((a, j) => <li key={j}>{a}</li>)}</ul>
        </div>
      )}
      {plan.risks.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-semibold">Risks</p>
          <ul className="list-disc pl-5 text-sm">{plan.risks.map((r, j) => <li key={j}>{r}</li>)}</ul>
        </div>
      )}
      {!waiting && (running || plan.status === 'finished' || plan.status === 'stopped') && (
        <p className="text-sm mt-2" role="status">{progress.done} of {progress.total} steps done. {STATUS_NOTE[plan.status] ?? ''}</p>
      )}
      {!waiting && !running && plan.status !== 'finished' && plan.status !== 'stopped' && STATUS_NOTE[plan.status] && (
        <p className="text-sm mt-2">{STATUS_NOTE[plan.status]}</p>
      )}
      {waiting && (
        <div className="flex flex-wrap gap-2 mt-3">
          <button className="btn btn-primary min-h-10" disabled={busy} onClick={onApprove}>Approve plan</button>
          <button className="btn min-h-10" disabled={busy} onClick={onChanges}>Request changes</button>
          <button className="btn min-h-10" disabled={busy} onClick={onReject}>Reject</button>
        </div>
      )}
      {running && (
        <div className="flex flex-wrap gap-2 mt-3">
          <button className="btn min-h-10" disabled={busy} onClick={onStop}>Stop plan</button>
        </div>
      )}
    </section>
  );
}
