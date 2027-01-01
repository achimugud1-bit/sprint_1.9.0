import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DAYS, activeDayNumber } from '../data/days';
import { useStore } from '../store/useStore';

/**
 * Seven-day strip for the selected day's week — matches the compact preview:
 * letter + date per day, current day green, off days dimmed.
 * ‹ › page by week; a small "now" chip jumps back to today when you've wandered off.
 */
export default function WeekStrip() {
  const selected = useStore((s) => s.selectedDay);
  const selectDay = useStore((s) => s.selectDay);

  const week = DAYS[selected - 1].week;
  const days = DAYS.filter((d) => d.week === week);
  const today = activeDayNumber(useStore((s) => s.settings.dayOverride));

  return (
    <div className="flex items-center gap-1.5">
      <button
        className="c-pager"
        onClick={() => selectDay(Math.max(1, selected - 7))}
        disabled={week <= 1}
        aria-label="Previous week"
      >
        <ChevronLeft size={17} />
      </button>

      <div className="c-wk flex-1 min-w-0">
        {days.map((d) => (
          <button
            key={d.n}
            onClick={() => selectDay(d.n)}
            title={`Day ${d.n} · ${d.date}${d.type === 'off' ? ' · off' : ''}`}
            className={`${d.n === selected ? 'now' : ''} ${d.type === 'off' ? 'off' : ''}`}
          >
            {d.weekday.slice(0, 1)}
            <b>{Number(d.date.slice(8, 10))}</b>
          </button>
        ))}
      </div>

      <button
        className="c-pager"
        onClick={() => selectDay(Math.min(84, selected + 7))}
        disabled={week >= 12}
        aria-label="Next week"
      >
        <ChevronRight size={17} />
      </button>

      {selected !== today && (
        <button className="c-now" onClick={() => selectDay(today)} title="Jump to the real today">
          now
        </button>
      )}
    </div>
  );
}
