import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Save } from 'lucide-react';
import { useStore } from '../../../store/useStore';
import { countsForWeek } from '../../sprint/day/model/compute';
import { backupNow } from '../../../lib/backup';
import { toCsv, downloadText } from '../../../lib/csv';
import { dayByN } from '../../../data/plan/days';
import { editRitualDraft, ritualDraftConflicts, ritualFields, type RitualDraft, type RitualFields } from '../../../lib/ritualDraft';

const QUESTIONS = [
  { key: 'workedMost', q: 'What worked most this week?' },
  { key: 'wastedMost', q: 'What died?' },
  { key: 'nextChannelMix', q: 'What is next week\'s channel mix?' },
] as const;

export default function Ritual() {
  const navigate = useNavigate();
  const selectedDay = useStore((s) => s.selectedDay);
  const touches = useStore((s) => s.touches);
  const money = useStore((s) => s.money);
  const rituals = useStore((s) => s.rituals);
  const saveRitual = useStore((s) => s.saveRitual);
  const toast = useStore((s) => s.toast);

  const [week, setWeek] = useState(dayByN(selectedDay).week);
  const counts = countsForWeek(touches, money, week);
  const saved = rituals.find((r) => r.week === week);

  const [drafts, setDrafts] = useState<Partial<Record<number, RitualDraft>>>({});
  const [blocked, setBlocked] = useState<Partial<Record<number, boolean>>>({});
  const [busy, setBusy] = useState(false);
  const draft = drafts[week];
  const revision = saved?.updatedAt ?? null;
  const savedValues = ritualFields(saved, counts);
  const form = { ...savedValues, ...draft?.edits };
  const conflict = blocked[week] || ritualDraftConflicts(draft, revision);
  const questionsId = useId();

  const edit = <K extends keyof RitualFields>(field: K, value: RitualFields[K]) => {
    setDrafts((all) => ({ ...all, [week]: editRitualDraft(all[week], savedValues, revision, field, value) }));
  };
  const clearDraft = () => setDrafts((all) => ({ ...all, [week]: undefined }));
  const useLatest = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await useStore.getState().hydrate();
      clearDraft();
      setBlocked((all) => ({ ...all, [week]: false }));
    } catch (e) {
      toast(`Could not load the latest review: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (conflict || busy) return;
    const { touchesCount, repliesCount, hiresCount, receivedTotal } = form;
    if (![touchesCount, repliesCount, hiresCount].every((n) => Number.isInteger(n) && n >= 0)
      || !Number.isFinite(receivedTotal) || receivedTotal < 0) {
      toast('Enter nonnegative whole numbers for counts and a valid payment total.');
      return;
    }
    setBusy(true);
    try {
      const written = await saveRitual({ week, ...form, updatedAt: 0 }, draft ? draft.basedOn : revision);
      if (!written) {
        setBlocked((all) => ({ ...all, [week]: true }));
        await useStore.getState().hydrate();
        return;
      }
      clearDraft();
      toast(`Ritual week ${week} saved`);
    } catch (e) {
      toast(`Could not save review: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 max-w-2xl">
      {/* header */}
      <div className="c-top">
        <div className="flex items-center gap-1.5 min-w-0">
          <button className="c-back" onClick={() => navigate('/more')} aria-label="Back to More">‹</button>
          <h1 className="font-display font-bold text-[22px] leading-tight">Sunday ritual</h1>
        </div>
        <span className={`c-pill shrink-0 ${conflict || draft ? 'a' : saved ? 'g' : ''}`}>
          {conflict ? 'Review changed' : draft ? 'Unsaved edits' : saved ? 'Saved' : 'Not yet saved'}
        </span>
      </div>
      {/* week picker */}
      <div className="card">
        <p className="text-xs text-muted mt-1">20 minutes. Counts start from your logs and can be corrected in the review. Saved corrections are separate from live log totals.</p>
        <div className="flex gap-1.5 mt-3.5 flex-wrap">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((w) => (
            <button key={w} onClick={() => setWeek(w)} disabled={busy} aria-pressed={week === w}
              className={`w-8 h-8 rounded-lg border font-mono text-xs ${
                week === w ? 'border-green text-green bg-green/10' : 'border-line text-muted'
              }`}>
              {w}
            </button>
          ))}
        </div>
      </div>

      {conflict && (
        <div className="card border-amber">
          <p className="text-sm text-amber" role="alert">This week’s saved review changed. Saving is blocked to keep the latest copy intact.</p>
          <p className="text-xs text-muted mt-1">Your edits are still here. Copy them or export a CSV before you discard them.</p>
          <button className="btn mt-2" disabled={busy} onClick={() => void useLatest()}>Discard my edits and use latest</button>
        </div>
      )}
      {/* counts */}
      <div className="card">
        <h2 className="font-display font-bold text-[15px] mb-3">Week {week} counts</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="Touches sent" value={form.touchesCount} onChange={(v) => edit('touchesCount', v)} live={counts.touches} disabled={busy} />
          <Field label="Replies" value={form.repliesCount} onChange={(v) => edit('repliesCount', v)} live={counts.replies} disabled={busy} />
          <Field label="Hires" value={form.hiresCount} onChange={(v) => edit('hiresCount', v)} live={counts.hires} disabled={busy} />
          <Field label="Received ($)" value={form.receivedTotal} onChange={(v) => edit('receivedTotal', v)} live={counts.received} disabled={busy} step={0.01} />
        </div>
        <p className="text-[10px] font-mono text-muted mt-2.5">grey numbers = computed from logs</p>
      </div>

      {/* questions */}
      <div className="card">
        <div className="flex flex-col">
          {QUESTIONS.map(({ key, q }) => (
            <div key={key} className="py-4 border-b border-dashed border-line first:pt-0 last:border-0 last:pb-0">
              <label className="label" htmlFor={`${questionsId}-${key}`}>{q}</label>
              <textarea id={`${questionsId}-${key}`} className="input" rows={2} value={form[key]} disabled={busy}
                onChange={(e) => edit(key, e.target.value)} />
            </div>
          ))}
        </div>
        <div className="flex gap-2 mt-4 flex-wrap">
          <button className="btn btn-primary" disabled={busy || conflict} onClick={() => void save()}><Save size={14} /> Save ritual</button>
          <button className="btn" onClick={() => {
            downloadText(`ritual-week-${week}.csv`, toCsv(
              ['week', 'touches', 'replies', 'hires', 'received', 'worked_most', 'wasted_most', 'next_channel_mix'],
              [[week, form.touchesCount, form.repliesCount, form.hiresCount, form.receivedTotal, form.workedMost, form.wastedMost, form.nextChannelMix]],
            ));
          }}><Download size={14} /> CSV</button>
          <button className="btn" onClick={() => void backupNow()}><Download size={14} /> Backup</button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, live, disabled, step = 1 }: {
  label: string; value: number; onChange: (v: number) => void; live: number; disabled: boolean; step?: number;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="input font-mono" type="number" min="0" step={step} value={value} disabled={disabled}
        aria-describedby={`${id}-live`} onChange={(e) => onChange(Number(e.target.value))} />
      <div id={`${id}-live`} className="text-[10px] font-mono text-muted mt-1">live: {live}</div>
    </div>
  );
}
