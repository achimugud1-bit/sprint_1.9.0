import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Save } from 'lucide-react';
import { useStore } from '../store/useStore';
import { countsForWeek } from '../lib/compute';
import { backupNow } from '../lib/backup';
import { toCsv, downloadText } from '../lib/csv';
import { dayByN } from '../data/days';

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

  const [form, setForm] = useState({ workedMost: '', wastedMost: '', nextChannelMix: '' });
  const [touchesCount, setTouchesCount] = useState(0);
  const [repliesCount, setRepliesCount] = useState(0);
  const [hiresCount, setHiresCount] = useState(0);
  const [receivedTotal, setReceivedTotal] = useState(0);

  useEffect(() => {
    const c = countsForWeek(touches, money, week);
    setTouchesCount(saved?.touchesCount ?? c.touches);
    setRepliesCount(saved?.repliesCount ?? c.replies);
    setHiresCount(saved?.hiresCount ?? c.hires);
    setReceivedTotal(saved?.receivedTotal ?? c.received);
    setForm({
      workedMost: saved?.workedMost ?? '',
      wastedMost: saved?.wastedMost ?? '',
      nextChannelMix: saved?.nextChannelMix ?? '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [week, saved?.week]);

  const save = async () => {
    await saveRitual({
      week, touchesCount, repliesCount, hiresCount, receivedTotal,
      workedMost: form.workedMost, wastedMost: form.wastedMost, nextChannelMix: form.nextChannelMix,
      updatedAt: 0,
    });
    toast(`Ritual week ${week} saved${saved ? '' : ' ✓'}`);
  };

  return (
    <div className="flex flex-col gap-4 max-w-2xl">
      {/* header */}
      <div className="c-top">
        <div className="flex items-center gap-1.5 min-w-0">
          <button className="c-back" onClick={() => navigate('/more')} aria-label="Back to More">‹</button>
          <h1 className="font-display font-bold text-[22px] leading-tight">Sunday ritual</h1>
        </div>
        <span className={`c-pill shrink-0 ${saved ? 'g' : ''}`}>{saved ? 'saved ✓' : 'not yet saved'}</span>
      </div>
      {/* week picker */}
      <div className="card">
        <p className="text-xs text-muted mt-1">20 minutes. Counts are autofilled from your logs — correct them if needed.</p>
        <div className="flex gap-1.5 mt-3.5 flex-wrap">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((w) => (
            <button key={w} onClick={() => setWeek(w)}
              className={`w-8 h-8 rounded-lg border font-mono text-xs ${
                week === w ? 'border-green text-green bg-green/10' : 'border-line text-muted'
              }`}>
              {w}
            </button>
          ))}
        </div>
      </div>

      {/* counts */}
      <div className="card">
        <h2 className="font-display font-bold text-[15px] mb-3">Week {week} counts</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="Touches sent" value={touchesCount} onChange={setTouchesCount} live={counts.touches} />
          <Field label="Replies" value={repliesCount} onChange={setRepliesCount} live={counts.replies} />
          <Field label="Hires" value={hiresCount} onChange={setHiresCount} live={counts.hires} />
          <Field label="Received ($)" value={receivedTotal} onChange={setReceivedTotal} live={counts.received} />
        </div>
        <p className="text-[10px] font-mono text-muted mt-2.5">grey numbers = computed from logs</p>
      </div>

      {/* questions */}
      <div className="card">
        <div className="flex flex-col">
          {QUESTIONS.map(({ key, q }) => (
            <div key={key} className="py-4 border-b border-dashed border-line first:pt-0 last:border-0 last:pb-0">
              <label className="label">{q}</label>
              <textarea className="input" rows={2} value={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            </div>
          ))}
        </div>
        <div className="flex gap-2 mt-4 flex-wrap">
          <button className="btn btn-primary" onClick={() => void save()}><Save size={14} /> Save ritual</button>
          <button className="btn" onClick={() => {
            downloadText(`ritual-week-${week}.csv`, toCsv(
              ['week', 'touches', 'replies', 'hires', 'received', 'worked_most', 'wasted_most', 'next_channel_mix'],
              [[week, touchesCount, repliesCount, hiresCount, receivedTotal, form.workedMost, form.wastedMost, form.nextChannelMix]],
            ));
          }}><Download size={14} /> CSV</button>
          <button className="btn" onClick={() => void backupNow()}><Download size={14} /> Backup</button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, live }: { label: string; value: number; onChange: (v: number) => void; live: number }) {
  return (
    <div className="min-w-0">
      <label className="label">{label}</label>
      <input className="input font-mono" type="number" min="0" value={value}
        onChange={(e) => onChange(Number(e.target.value))} />
      <div className="text-[10px] font-mono text-muted mt-1">live: {live}</div>
    </div>
  );
}
