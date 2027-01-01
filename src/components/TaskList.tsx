import { useApp } from '../lib/AppContext';
import { toggleTask, visibleTask } from '../lib/logic';
import { sortForDisplay, type DayData, type Device, type Task } from '../lib/schedule';
import { todayIso } from '../lib/dates';
import EvidenceUpload from './EvidenceUpload';

const DEVICE_LABEL: Record<Device, { icon: string; text: string }> = {
  LAPTOP: { icon: '💻', text: 'Laptop' },
  EITHER: { icon: '🔀', text: 'Either' },
  PHONE: { icon: '📱', text: 'Phone' },
};

const DYNAMIC_NOTE: Record<NonNullable<Task['dynamic']>, string> = {
  AUTO_FOLLOWUP: 'Live slot: follow-ups due today appear in the panel above.',
  AUTO_INVOICE_CHASE: 'Live slot: invoices delivered 3+ days ago appear in the panel above.',
};

function durationLabel(min: number): string {
  if (min === 0) return 'untimed';
  if (min % 60 === 0) return `${min / 60}h`;
  return `${min}m`;
}

/** Laptop → Either → Phone for display. Guide order is kept inside each group. */
export default function TaskList({ day }: { day: DayData }) {
  const { state, update } = useApp();
  const tasks = sortForDisplay(day.tasks);

  function onToggle(task: Task) {
    const nowIso = todayIso();
    const nowTs = new Date().toISOString();
    update((s) => toggleTask(s, task, nowIso, nowTs));
  }

  return (
    <ol className="space-y-3" aria-label={`Tasks for day ${day.day}`}>
      {tasks.map((task) => {
        const done = !!state.completed[task.id];
        const v = visibleTask(task, state.clearance);
        const device = DEVICE_LABEL[task.device];
        const derivedNote = task.meta.derived
          ? `Derived, not stated in the guide: ${task.meta.derivedFields.join(', ')}`
          : 'Stated in the guide';
        return (
          <li key={task.id} className={`card flex gap-3 ${done ? 'opacity-60' : ''}`}>
            <button
              type="button"
              role="checkbox"
              aria-checked={done}
              aria-label={`Mark complete: ${v.title}`}
              onClick={() => onToggle(task)}
              className={`mt-0.5 h-6 w-6 shrink-0 rounded-md border-2 text-sm font-bold ${
                done ? 'border-shopify bg-shopify text-ink' : 'border-paper/40 text-transparent'
              }`}
            >
              ✓
            </button>

            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-paper/60">
                <span title={`Device: ${device.text}`}>
                  {device.icon} {device.text}
                </span>
                <span className="uppercase tracking-wide">{task.category}</span>
                <span>{durationLabel(task.durationMin)}</span>
                {task.meta.derived && (
                  <span className="rounded bg-amber/15 px-1.5 text-amber" title={derivedNote}>
                    derived
                  </span>
                )}
                {task.source === 'added' && (
                  <span className="rounded bg-shopify/15 px-1.5 text-shopify" title="Added by the app spec, not in the guide">
                    added
                  </span>
                )}
              </div>

              <p className={`text-[15px] leading-snug ${done ? 'line-through' : ''}`}>
                {v.locked && (
                  <span className="mr-1" aria-label="Locked, client-gated" title="Locked (client work)">
                    🔒
                  </span>
                )}
                {v.title}
              </p>

              {task.dynamic && <p className="text-xs italic text-paper/50">{DYNAMIC_NOTE[task.dynamic]}</p>}

              {!v.usingFallback &&
                task.evidencePaths?.map((p) => <EvidenceUpload key={p} path={p} />)}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
