import { Check, Moon } from 'lucide-react';
import { dayByN } from '../../../../data/plan/days';
import { OUTREACH_FLOOR, TARGET_SUCCESS } from '../../../../data/plan/planConstants';
import { useStore } from '../../../../store/useStore';
import { followupsDue, invoicesDue, localIso, tasksForScenario } from '../model/compute';
import { sumReceivedNet } from '../../../../lib/fees';
import WeekStrip from '../../../../components/WeekStrip';
import TaskRow from '../../../../components/TaskRow';
import CollapsibleSection from '../../../../shared/components/CollapsibleSection';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(date: string): string {
  const d = Number(date.slice(8, 10));
  const m = Number(date.slice(5, 7));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(Number(date.slice(0, 4)), m - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS_SHORT[m - 1]}`;
}

/** Today — exactly the preview's structure: header, week strip, one summary card,
 *  one amber alert, one Up-next card, everything else as short rows. */
export default function DayView() {
  const n = useStore((s) => s.selectedDay);
  const settings = useStore((s) => s.settings);
  const touches = useStore((s) => s.touches);
  const money = useStore((s) => s.money);
  const completion = useStore((s) => s.completion);

  const day = dayByN(n);
  const tasks = tasksForScenario(day, settings.scenario);

  const autoFollowups = followupsDue(touches);
  const autoInvoices = invoicesDue(money);
  const sentToday = touches.filter((t) => t.date === localIso() && t.sent).length;
  const floorMissing = day.type === 'work' && day.weekday !== 'Sun' && sentToday < OUTREACH_FLOOR;

  const actionable = tasks.filter((t) => t.minutes > 0);
  const doneCount = actionable.filter((t) => completion[t.id]?.done).length;
  const received = sumReceivedNet(money);

  const upNext = tasks.find((t) => t.minutes > 0 && !completion[t.id]?.done)
    ?? tasks.find((t) => !completion[t.id]?.done);
  const later = upNext ? tasks.filter((t) => t.id !== upNext.id) : tasks;

  const lockedTask = tasks.find((t) => t.gated && !settings.clearance);

  // exactly one amber line, strict priority
  const alertText = floorMissing
    ? `Outreach floor not met — ${OUTREACH_FLOOR - sentToday} more to send today.`
    : lockedTask
      ? 'Client work stays locked until clearance is ON — do the fallback instead.'
      : autoFollowups.length > 0
        ? `${autoFollowups.length} follow-up${autoFollowups.length > 1 ? 's' : ''} due today — see the Outreach log.`
        : autoInvoices.length > 0
          ? `${autoInvoices.length} invoice chase${autoInvoices.length > 1 ? 's' : ''} due — see the Money log.`
          : day.banner[0] ?? null;

  const pct = actionable.length > 0 ? Math.round((doneCount / actionable.length) * 100) : 0;

  return (
    <div className="flex flex-col gap-3">
      {/* header */}
      <div className="c-top">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-[22px] leading-tight">Today</h1>
          <div className="c-sub">{shortDate(day.date)}, day {day.n} of 84</div>
        </div>
        <span className="c-pill shrink-0">Phase {day.phase}</span>
      </div>

      {/* week strip */}
      <WeekStrip />

      {/* today's plan */}
      <CollapsibleSection storageKey="sc.today.plan" title="Today's plan" meta={`${doneCount} of ${actionable.length} done`}>
      <div className="c-card">
        <div className="c-bar"><i style={{ width: `${pct}%` }} /></div>
        <div className="c-between text-[12.5px] text-muted">
          <span>Messages <b className="font-mono text-cream">{sentToday}/{OUTREACH_FLOOR}</b></span>
          <span>Received <b className="font-mono text-cream">${received}</b> of ${TARGET_SUCCESS}</span>
        </div>
      </div>
      </CollapsibleSection>

      {actionable.length > 0 && doneCount === actionable.length && (
        <div className="c-card c-complete" role="status">
          <span><Check size={18} strokeWidth={3} /></span>
          <div>
            <b className="text-[15px]">Day {day.n} complete</b>
            <p className="text-[12.5px] text-muted">All {doneCount} tasks done.</p>
          </div>
        </div>
      )}

      {/* single amber line */}
      {alertText && <div className="c-alert">{alertText}</div>}

      {day.type === 'off' ? (
        <div className="c-card text-center py-10">
          <Moon size={28} className="mx-auto text-muted" />
          <p className="mt-2.5 text-muted text-sm">{day.tasks[0]?.detail ?? 'Rest day.'}</p>
        </div>
      ) : (
        <>
          {upNext && <TaskRow key={upNext.id} task={upNext} day={day} variant="next" />}

          {later.length > 0 && (
            <CollapsibleSection storageKey="sc.today.later" title={upNext ? 'Later today' : 'Done today'} meta={`${later.length}`}>
              <div className="c-card c-tight">
                {later.map((t) => (
                  <TaskRow key={t.id} task={t} day={day} variant="row" />
                ))}
              </div>
            </CollapsibleSection>
          )}
        </>
      )}
    </div>
  );
}
