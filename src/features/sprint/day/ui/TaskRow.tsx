import { useId, useState } from 'react';
import { Check, Zap, Lock, BookOpen } from 'lucide-react';
import type { Day, Task } from '../../../../data/plan/types';
import { useStore } from '../../../../store/useStore';
import EvidenceSlotView from '../../../evidence/ui/EvidenceSlot';
import TaskGuide from '../../guide/ui/TaskGuide';

const DEVICE_LABEL = { laptop: 'Laptop', either: 'Either', phone: 'Phone' } as const;

function tick() {
  const muted = useStore.getState().settings.muted;
  if (muted) return;
  try {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.05);
    setTimeout(() => void ctx.close(), 300);
  } catch { /* audio unavailable */ }
}

type Props = { task: Task; day: Day; variant?: 'next' | 'row' };

/**
 * Compact task presentation, exactly per the preview:
 * - variant "next": the single Up-next card (green left edge, detail clamped to 2 lines, meta pills)
 * - variant "row": one 54px line (title + mono meta), tap opens the full text, evidence, fallback
 */
export default function TaskRow({ task, day, variant = 'row' }: Props) {
  const completion = useStore((s) => s.completion);
  const toggleTask = useStore((s) => s.toggleTask);
  const clearance = useStore((s) => s.settings.clearance);
  const toast = useStore((s) => s.toast);
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();

  const [guideOpen, setGuideOpen] = useState(false);

  const locked = Boolean(task.gated) && !clearance;
  const [ticking, setTicking] = useState(false);
  const done = ticking || Boolean(completion[task.id]?.done);
  const longDetail = (task.detail?.length ?? 0) > 110;
  const evCount = task.evidence?.length ?? 0;

  const onTick = () => {
    if (locked) { toast('Locked — clearance is OFF. Do the fallback instead.'); return; }
    if (ticking) return;
    if (done) { void toggleTask(task.id, false); return; }
    tick();
    // show the tick before the task moves down the list
    setTicking(true);
    setTimeout(() => { void toggleTask(task.id, true).finally(() => setTicking(false)); }, 320);
  };

  const chk = (
    <button
      type="button"
      aria-label={`${done ? 'Mark not done' : 'Mark done'}: ${task.title}`}
      aria-disabled={locked || ticking}
      className={`c-chk ${done ? 'done' : ''} ${locked ? 'opacity-40 cursor-not-allowed' : ''}`}
      onClick={onTick}
    >
      <Check size={13} strokeWidth={3} />
    </button>
  );

  /* ── Up next card ─────────────────────────────── */
  if (variant === 'next') {
    return (
      <div className={`c-card c-next ${locked ? 'locked' : ''} ${done ? 'opacity-65' : ''}`}>
        <div className="flex items-center gap-3">
          {chk}
          <h3 className={`c-strike font-semibold text-[15px] leading-snug min-w-0 ${done ? 'on' : ''}`}>
            {task.title}
          </h3>
        </div>

        {locked && task.fallback ? (
          <p className="c-next-detail clamp-off !text-amber !ml-[34px] border-l-2 border-amber pl-2.5 mt-1.5">
            Locked — do this instead: {task.fallback}
          </p>
        ) : (
          task.detail && (
            <>
              <p className={`c-next-detail ${expanded || !longDetail ? 'clamp-off' : ''}`}>{task.detail}</p>
              {longDetail && (
                <button
                  className="-mt-2 ml-[34px] mb-2 text-[12px] text-green hover:underline"
                  onClick={() => setExpanded((v) => !v)}
                >
                  {expanded ? 'show less' : 'show more'}
                </button>
              )}
            </>
          )
        )}

        <div className="c-meta">
          <span className="c-pill m">{task.minutes} min</span>
          <span className="c-pill">{DEVICE_LABEL[task.device]}</span>
          {task.auto && (
            <span className="c-pill g inline-flex items-center gap-1"><Zap size={10} /> AUTO</span>
          )}
          {locked && <span className="c-pill a inline-flex items-center gap-1"><Lock size={10} /> locked</span>}
          <button
            className="c-pill s !text-green hover:border-green inline-flex items-center gap-1 whitespace-nowrap"
            aria-expanded={guideOpen}
            onClick={() => setGuideOpen((v) => !v)}
          >
            <BookOpen size={11} /> {guideOpen ? 'Hide guide' : 'Guide'}
          </button>
        </div>

        {guideOpen && <TaskGuide task={task} day={day} />}

        {evCount > 0 && (
          <div className="mt-2.5 ml-[34px] pt-2.5 border-t border-dashed border-line flex flex-wrap gap-2">
            {task.evidence!.map((slot) => (
              <EvidenceSlotView key={slot.id} slot={slot} day={day} taskId={task.id} />
            ))}
          </div>
        )}
      </div>
    );
  }

  /* ── One-line row ─────────────────────────────── */
  const meta = [
    `${task.minutes} min, ${task.device}`,
    task.auto ? 'AUTO' : null,
    locked ? 'locked' : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="c-item">
      <div className="c-row !py-0 !cursor-default">
        {chk}
        <button
          type="button"
          className="flex flex-1 min-w-0 items-center gap-3 min-h-[53px] py-2.5 text-left cursor-pointer"
          aria-expanded={expanded}
          aria-controls={expanded ? detailsId : undefined}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="c-t">
            <b className={`c-strike ${done ? 'on' : ''}`}>{task.title}</b>
            <small className="font-mono">{meta}</small>
          </span>
          {evCount > 0 ? (
            <span className="c-pill s">{evCount} file{evCount > 1 ? 's' : ''}</span>
          ) : locked ? (
            <span className="c-pill a">locked</span>
          ) : (
            <span aria-hidden="true" className={`c-chev ${expanded ? 'open' : ''}`}>›</span>
          )}
        </button>
      </div>

      {expanded && (
        <div className="c-row-body c-reveal" id={detailsId}>
          {task.detail && (
            <p className="text-[13px] text-muted leading-relaxed">{task.detail}</p>
          )}
          {locked && task.fallback && (
            <p className="text-xs text-amber border-l-2 border-amber pl-2.5 mt-2">
              Locked — do this instead: {task.fallback}
            </p>
          )}
          {task.auto && (
            <p className="text-[11.5px] text-green mt-2 inline-flex items-center gap-1">
              <Zap size={11} /> AUTO slot — computed from your logs
            </p>
          )}
          <div className="mt-2">
            <button
              className="c-pill s !text-green hover:border-green inline-flex items-center gap-1 whitespace-nowrap"
              aria-expanded={guideOpen}
              onClick={() => setGuideOpen((v) => !v)}
            >
              <BookOpen size={11} /> {guideOpen ? 'Hide guide' : 'Guide'}
            </button>
          </div>
          {guideOpen && <div className="-ml-[34px]"><TaskGuide task={task} day={day} /></div>}
          {evCount > 0 && (
            <div className="mt-2.5 pt-2.5 border-t border-dashed border-line flex flex-wrap gap-2">
              {task.evidence!.map((slot) => (
                <EvidenceSlotView key={slot.id} slot={slot} day={day} taskId={task.id} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
