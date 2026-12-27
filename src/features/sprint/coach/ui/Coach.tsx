import { useState } from 'react';
import { useStore } from '../../../../store/useStore';
import { CHECKPOINTS } from '../../../../data/plan/checkpoints';
import { CHECKPOINT_DAYS, KEY_DATES } from '../../../../data/plan/planConstants';
import { checkpointAnswer, localIso, totalTouchesSent } from '../../day/model/compute';
import { sumReceivedNet } from '../../../../lib/fees';
import { dayByN } from '../../../../data/plan/days';
import { isIsoCalendarDate } from '../../../../lib/recordDates';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(date: string): string {
  const d = Number(date.slice(8, 10));
  const m = Number(date.slice(5, 7));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(Number(date.slice(0, 4)), m - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS_SHORT[m - 1]}`;
}

/** Coach — preview structure: next checkpoint card, clearance switch, season seg, key dates. */
export default function Coach() {
  const settings = useStore((s) => s.settings);
  const patchSettings = useStore((s) => s.patchSettings);
  const touches = useStore((s) => s.touches);
  const money = useStore((s) => s.money);
  const rituals = useStore((s) => s.rituals);
  const completion = useStore((s) => s.completion);
  const selectedDay = useStore((s) => s.selectedDay);
  const toast = useStore((s) => s.toast);

  const [clearancePanel, setClearancePanel] = useState<'confirm' | 'date' | null>(null);
  const [savingClearance, setSavingClearance] = useState(false);
  const [newDate, setNewDate] = useState('');
  const [showAll, setShowAll] = useState(false);

  const cpN = CHECKPOINT_DAYS.find((c) => c >= selectedDay) ?? 84;
  const cpDay = dayByN(cpN);
  const cp = CHECKPOINTS.find((c) => c.day === cpN)!;
  const now = new Date();
  const answer = checkpointAnswer(cpN, touches, money, rituals, now, completion);
  const diagnostic = cp.branches.find((b) => b.when === answer.branch)?.text;

  const received = sumReceivedNet(money);
  const sent = totalTouchesSent(touches);

  // numeric progress pairs where the plan defines a number
  const pair: [number, number] | null =
    cpN === 7 ? [sent, 10]
      : cpN === 14 ? [sent, 30]
        : cpN === 42 ? [received, 100]
          : cpN === 56 ? [received, 150]
            : cpN === 84 ? [received, 300]
              : null;

  const barPct = pair ? Math.min(100, Math.max(0, (pair[0] / pair[1]) * 100)) : null;
  const barColor = answer.state === 'PASS' ? 'var(--green)' : answer.state === 'NOT YET' ? 'var(--amber)' : 'var(--muted)';

  const statePill = answer.state === 'PASS'
    ? { label: 'Passed', cls: 'c-pill g' }
    : answer.state === 'NOT YET'
      ? { label: 'Not reached', cls: 'c-pill a' }
      : { label: 'Pending', cls: 'c-pill' };

  const saveClearance = async (clearance: boolean, date: string) => {
    if (savingClearance || !isIsoCalendarDate(date)) return;
    setSavingClearance(true);
    try {
      await patchSettings({ clearance, clearanceDate: date });
      setClearancePanel(null);
      toast(clearance ? 'Clearance ON — client tasks unlocked' : 'Clearance OFF — client tasks gated again');
    } catch (e) {
      toast(`Could not save clearance: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingClearance(false);
    }
  };

  // key dates: upcoming first, fall back to the full list at the end of the sprint
  let keyDates = Object.entries(KEY_DATES)
    .filter(([k, v]) => v && Number(k) >= selectedDay)
    .map(([k, v]) => ({ n: Number(k), text: v }));
  if (keyDates.length === 0) {
    keyDates = Object.entries(KEY_DATES).filter(([, v]) => v).map(([k, v]) => ({ n: Number(k), text: v }));
  }

  return (
    <div className="flex flex-col gap-3">
      {/* header */}
      <div className="c-top">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-[22px] leading-tight">Coach</h1>
          <div className="c-sub">
            {cpDay.n === selectedDay ? 'Checkpoint today · ' : 'Next checkpoint '}{shortDate(cpDay.date)}
          </div>
        </div>
        <span className={`${statePill.cls} shrink-0`}>{statePill.label}</span>
      </div>

      {/* next checkpoint */}
      <div className="c-card">
        <button className="w-full text-left cursor-pointer" onClick={() => setShowAll((v) => !v)}>
          <div className="c-between">
            <h3 className="font-semibold text-[15px]">{cp.label}</h3>
            <span className="font-mono text-[12.5px] text-muted">
              {pair ? `${Math.round(pair[0] * 100) / 100} of ${pair[1]} ${cpN <= 14 ? 'sent' : 'received'}` : answer.state}
            </span>
          </div>
          {barPct !== null && <div className="c-bar"><i style={{ width: `${barPct}%`, background: barColor }} /></div>}
          <div className="text-[12.5px] text-muted leading-snug">{answer.detail}</div>
          {diagnostic && <div className="text-[12.5px] text-muted mt-1">{diagnostic}</div>}
          <div className="text-[11.5px] text-green mt-2">
            {showAll ? 'Hide' : 'Show'} all 8 checkpoints {showAll ? '▴' : '▾'}
          </div>
        </button>

        {showAll && (
          <div className="grid gap-3 md:grid-cols-2 mt-3 pt-3 border-t border-line">
            {CHECKPOINTS.map((c) => {
              const a = checkpointAnswer(c.day, touches, money, rituals, now, completion);
              const advice = c.branches.find((b) => b.when === a.branch)?.text;
              const d = dayByN(c.day);
              const color = a.state === 'PASS' ? 'text-green' : a.state === 'NOT YET' ? 'text-amber' : 'text-muted';
              return (
                <div key={c.day} className="cp-card">
                  <div className="flex items-center gap-2.5 flex-wrap mb-2">
                    <span className="pill">D{c.day} · {d.date}</span>
                    <span className={`font-mono text-xs font-bold ml-auto ${color}`}>{a.state}</span>
                    {a.branch && <span className="pill red">{a.branch}</span>}
                  </div>
                  <p className="text-sm font-semibold leading-snug">{c.question}</p>
                  <p className="text-xs text-muted mt-1.5 leading-relaxed">{a.detail}</p>
                  {advice && <p className="text-xs text-muted mt-1">{advice}</p>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* clearance switch */}
      <div className="c-card">
        <div className="c-between">
          <div className="c-t">
            <b>Client work clearance</b>
            <small>{settings.clearance ? 'On: client tasks unlocked' : 'Off: client tasks show a fallback'}</small>
            {isIsoCalendarDate(settings.clearanceDate) && <small>Recorded date: {settings.clearanceDate}</small>}
          </div>
          <button
            className={`c-sw ${settings.clearance ? 'on' : ''}`}
            aria-pressed={settings.clearance}
            aria-label="Client work clearance"
            disabled={savingClearance}
            onClick={() => settings.clearance ? setClearancePanel('confirm') : void saveClearance(true, localIso())}
          />
        </div>

        {settings.clearance && clearancePanel && (
          <div className="mt-3 rounded-xl border border-danger/50 bg-danger/10 p-3 text-[13px]">
            <div className="text-danger font-semibold">Turn clearance off?</div>
            <p className="mt-1 text-muted text-[12.5px]">Client tasks will lock and show their fallbacks again.</p>
            <div className="flex gap-2 mt-2.5 flex-wrap">
              <button className="btn" disabled={savingClearance} onClick={() => setClearancePanel(null)}>Keep it on</button>
              {clearancePanel === 'confirm' && (
                <>
                  <button className="btn" disabled={savingClearance} onClick={() => void saveClearance(false, localIso())}>Turn off (record today)</button>
                  <button className="btn" onClick={() => { setNewDate(''); setClearancePanel('date'); }}>Choose another date</button>
                </>
              )}
            </div>
            {clearancePanel === 'date' && (
              <div className="mt-2.5 flex gap-2 items-end flex-wrap">
                <label className="label">
                  Date to record
                  <input type="date" className="input !w-auto" value={newDate} required disabled={savingClearance}
                    onChange={(e) => setNewDate(e.target.value)} />
                </label>
                <button className="btn" disabled={savingClearance || !isIsoCalendarDate(newDate)}
                  onClick={() => void saveClearance(false, newDate)}>Turn off with this date</button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* season 2 hours */}
      <div className="c-card">
        <h3 className="font-semibold text-[15px]">Season 2 hours</h3>
        <div className="c-seg">
          {(['A', 'B', 'C'] as const).map((s) => (
            <button
              key={s}
              className={settings.scenario === s ? 'on' : ''}
              onClick={() => void patchSettings({ scenario: s })}
            >{s}</button>
          ))}
        </div>
        <div className="text-[12.5px] text-muted">A is 2 to 2.5 hours, B is 1.5 hours, C is 4 hours.</div>
      </div>

      {/* key dates */}
      <h3 className="font-semibold text-[15px] px-0.5">Key dates</h3>
      <div className="c-card c-tight">
        {keyDates.map(({ n, text }) => {
          const d = dayByN(n);
          const m = Number(d.date.slice(5, 7));
          const dd = Number(d.date.slice(8, 10));
          return (
            <div key={n} className="c-item">
              <div className="c-row !cursor-default">
                <span className="c-d">{d.weekday} {dd} {MONTHS_SHORT[m - 1]}</span>
                <div className="c-t"><b>{text}</b></div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
