import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, Pencil } from 'lucide-react';
import { useStore } from '../../../../store/useStore';
import { dayByN } from '../../../../data/plan/days';
import WeekStrip from '../../../../components/WeekStrip';
import RenderMd from '../../../../shared/components/RenderMd';
import Drawer from '../../../../shared/components/Drawer';
import CopyZone from '../../../../components/CopyZone';

/** The day's guide: one section per task (or one "Add guide" card). */
export default function Guide() {
  const navigate = useNavigate();
  const location = useLocation();
  const n = useStore((s) => s.selectedDay);
  const guides = useStore((s) => s.guides);
  const saveGuide = useStore((s) => s.saveGuide);
  const toast = useStore((s) => s.toast);
  const day = dayByN(n);
  const guide = guides[n];

  const [editOpen, setEditOpen] = useState(false);
  const [raw, setRaw] = useState('');
  const [saving, setSaving] = useState(false);

  const jump = new URLSearchParams(location.search).get('t');
  useEffect(() => {
    if (!jump) return;
    const el = document.getElementById(`sec-${jump}`);
    if (el) {
      const timer = setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 200);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [jump, n, guide]);

  const openEditor = () => {
    setRaw(guide?.raw ?? '');
    setEditOpen(true);
  };

  const save = async () => {
    if (!raw.trim()) { toast('Paste some instructions first'); return; }
    setSaving(true);
    try {
      const count = await saveGuide(n, raw);
      setEditOpen(false);
      toast(`Day ${n} guide saved · ${count} section(s)`);
    } catch (e) {
      toast(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="c-top">
        <div className="c-top-l">
          <button className="c-back" onClick={() => navigate('/')}><ChevronLeft size={14} /></button>
          <div>
            <h1 className="text-[19px] font-display font-bold leading-none">Guide</h1>
            <div className="c-sub">Day {n} · {day.date} · {guide ? `${guide.sections.length} sections` : 'not written yet'}</div>
          </div>
        </div>
        <button className="c-pill" onClick={openEditor}>
          <Pencil size={13} /> {guide ? 'Replace' : 'Add'}
        </button>
      </div>

      <WeekStrip />

      {!guide ? (
        <div className="c-card">
          <h2 className="font-semibold text-[15px] mb-1.5">No guide for Day {n} yet</h2>
          <p className="text-[13px] text-muted leading-relaxed">
            Paste your step-by-step walkthrough for this day — the app splits it into one section per task
            and stores it against Day {n}. Add it here on the web and it syncs to your phone.
          </p>
          <button className="btn btn-primary w-full mt-3" onClick={openEditor}>
            Paste a guide for Day {n}
          </button>
        </div>
      ) : (
        <>
          {guide.sections.map((sec) => (
            <div key={sec.id} id={`sec-${sec.taskId ?? sec.id}`} className="c-card scroll-mt-4">
              <h3 className="font-display font-bold text-[15px] mb-1.5 leading-snug">{sec.title}</h3>
              <CopyZone><RenderMd text={sec.body} /></CopyZone>
            </div>
          ))}
          <p className="text-[11.5px] font-mono text-muted text-center pb-2">
            Day {n} guide · saved {new Date(guide.updatedAt).toLocaleString()} · syncs across your devices
          </p>
        </>
      )}

      <Drawer open={editOpen} title={`Guide for Day ${n}`} onClose={() => setEditOpen(false)}>
        <p className="text-[13px] text-muted mb-2">
          Paste the full walkthrough for this day (markdown ok). The app splits it into per-task sections —
          Groq arranges it automatically when your key is set in Settings → Groq AI.
        </p>
        <textarea
          className="input font-mono text-[12.5px] leading-relaxed"
          rows={14}
          placeholder={'## DAY N · date\n\n### TASK 1 · …\n**Step 1:** …\n\n## DAY N CHECKLIST\n- [ ] …'}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
        />
        <div className="flex gap-2 mt-3">
          <button className="btn flex-1" onClick={() => setEditOpen(false)} disabled={saving}>Cancel</button>
          <button className="btn btn-primary flex-1" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save guide'}
          </button>
        </div>
      </Drawer>
    </div>
  );
}
