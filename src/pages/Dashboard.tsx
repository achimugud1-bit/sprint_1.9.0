import { useState } from 'react';
import { Link } from 'react-router-dom';
import TaskList from '../components/TaskList';
import EvidenceUpload from '../components/EvidenceUpload';
import { useApp } from '../lib/AppContext';
import { addDaysIso, dayNumberForIso, isoForDayNumber, longLabel, SPRINT_DAYS, todayIso } from '../lib/dates';
import {
  autoFollowUps,
  hoursForScenario,
  invoiceChases,
  l2eEvidencePath,
  l2eStatus,
  logFollowUp,
  studyPauseStatus,
} from '../lib/logic';
import { getDay, PHASE_NAMES } from '../lib/schedule';

function initialDay(today: string): number {
  const n = dayNumberForIso(today);
  if (n) return n;
  return today < isoForDayNumber(1) ? 1 : SPRINT_DAYS;
}

export default function Dashboard() {
  const { state, update } = useApp();
  const today = todayIso();
  const todayNumber = dayNumberForIso(today);
  const [selected, setSelected] = useState<number>(() => initialDay(today));
  const day = getDay(selected)!;
  const isToday = selected === todayNumber;
  const hours = hoursForScenario(day, state.scenario);
  const l2e = l2eStatus(state, today);
  const pause = studyPauseStatus(state, today);
  const followUps = isToday ? autoFollowUps(state.touches, today, state.followUpLog) : [];
  const chases = isToday ? invoiceChases(state.money, today) : [];
  const beforeStart = today < isoForDayNumber(1);
  const afterEnd = today > isoForDayNumber(SPRINT_DAYS);

  return (
    <div className="space-y-4">
      {/* Day navigation */}
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn" onClick={() => setSelected((n) => Math.max(1, n - 1))} disabled={selected <= 1}>
          ← Prev
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn"
            onClick={() => setSelected(initialDay(today))}
            disabled={isToday}
          >
            Today
          </button>
          <label className="sr-only" htmlFor="day-select">
            Choose day
          </label>
          <select
            id="day-select"
            value={selected}
            onChange={(e) => setSelected(Number(e.target.value))}
            className="rounded-xl border border-paper/20 bg-ink px-2 py-2 text-sm"
          >
            {Array.from({ length: SPRINT_DAYS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                Day {n}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => setSelected((n) => Math.min(SPRINT_DAYS, n + 1))}
          disabled={selected >= SPRINT_DAYS}
        >
          Next →
        </button>
      </div>

      {(beforeStart || afterEnd) && (
        <p className="card text-sm text-amber">
          {beforeStart
            ? 'The sprint starts Mon 21 Dec 2026. Showing Day 1.'
            : 'The sprint ended on Sun 14 Mar 2027. Showing Day 84.'}
        </p>
      )}

      {/* Day header */}
      <section className="card space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-2xl font-bold text-shopify">Day {day.day}</h2>
          <span className="text-sm text-paper/70">{longLabel(day.iso)}</span>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-paper/80">
          <span>
            <strong className="text-amber">{hours.label}</strong>
          </span>
          <span>{PHASE_NAMES[day.phase]}</span>
          <span>Season {day.season}</span>
          <span>Week {day.week}: {day.weekName}</span>
        </div>
        {hours.note && <p className="text-xs text-amber">{hours.note}</p>}
      </section>

      {/* Banner (rules for the day) */}
      <section className="rounded-2xl border border-amber/40 bg-amber/10 p-4 text-sm leading-relaxed">
        <p className="font-semibold text-amber">Rules for the day</p>
        <p className="mt-1">{day.banner}</p>
        {day.keyDates.length > 0 && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-paper/90">
            {day.keyDates.map((k) => (
              <li key={k}>{k}</li>
            ))}
          </ul>
        )}
      </section>

      {/* Live slots (today only) */}
      {isToday && (
        <section className="card space-y-3" aria-label="Live slots">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Live slots</h3>

          {l2e && !l2e.declared && (
            <div className="rounded-xl border border-amber/40 p-3 text-sm">
              <p className="font-medium text-amber">
                Send Learn2Earn written declaration:{' '}
                {l2e.daysLeft >= 0 ? `${l2e.daysLeft} day(s) left (due ${l2e.dueIso})` : `OVERDUE since ${l2e.dueIso}`}
              </p>
              <p className="mt-1 text-paper/70">
                Clock started on your first client work. Email support@learn2earn.ng, then mark it sent.
              </p>
              <button
                type="button"
                className="btn btn-primary mt-2"
                onClick={() => update((s) => ({ ...s, l2eDeclaredIso: today }))}
              >
                Mark declaration sent today
              </button>
            </div>
          )}
          {l2e?.declared && state.l2eDeclaredIso && (
            <div className="rounded-xl border border-shopify/40 p-3 text-sm">
              <p className="text-shopify">Declaration sent on {state.l2eDeclaredIso}.</p>
              <EvidenceUpload path={l2eEvidencePath(state.l2eDeclaredIso)} label="Upload declaration" />
            </div>
          )}

          {followUps.length > 0 && (
            <div className="space-y-2 text-sm">
              <p className="font-medium">AUTO follow-ups due today</p>
              {followUps.map(({ touch, offset }) => (
                <div key={`${touch.id}-${offset}`} className="flex items-center justify-between gap-2 rounded-xl border border-paper/10 p-2">
                  <span>
                    {touch.name} ({touch.channel}), day {offset} with no reply
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary shrink-0"
                    onClick={() => update((s) => logFollowUp(s, touch.id, offset, today))}
                  >
                    Log follow-up
                  </button>
                </div>
              ))}
            </div>
          )}

          {chases.length > 0 && (
            <div className="space-y-2 text-sm">
              <p className="font-medium">AUTO invoice chase</p>
              {chases.map(({ entry, daysSince }) => (
                <p key={entry.id} className="rounded-xl border border-paper/10 p-2">
                  {entry.client}: ${entry.amount} delivered {daysSince} days ago, not received.{' '}
                  <Link to="/progress" className="text-shopify underline">
                    Record payment
                  </Link>
                </p>
              ))}
            </div>
          )}

          {followUps.length === 0 && chases.length === 0 && !(l2e && !l2e.declared) && (
            <p className="text-sm text-paper/50">Nothing due right now.</p>
          )}
        </section>
      )}

      {/* Tasks */}
      <section className="space-y-3" aria-label="Task list">
        <div className="flex items-center justify-between text-sm text-paper/60">
          <span>
            {day.tasks.filter((t) => state.completed[t.id]).length} of {day.tasks.length} done
          </span>
          <span>Study pause: {pause.lifted ? 'lifted' : 'paused'}</span>
        </div>
        <TaskList day={day} />
      </section>

      {/* Reference: the next day's date, for planning ahead */}
      <p className="text-center text-xs text-paper/40">
        Next day: {longLabel(addDaysIso(day.iso, 1))}
      </p>
    </div>
  );
}
