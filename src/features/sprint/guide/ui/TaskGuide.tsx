import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { Day, Task } from '../../../../data/plan/types';
import { useStore } from '../../../../store/useStore';
import CopyZone from './CopyZone';
import RenderMd from '../../../../shared/components/RenderMd';
import Drawer from '../../../../shared/components/Drawer';

/** The guide for one task, shown inside the task itself. */
export default function TaskGuide({ task, day }: { task: Task; day: Day }) {
  const guide = useStore((s) => s.guides[day.n]);
  const saveTaskGuide = useStore((s) => s.saveTaskGuide);
  const toast = useStore((s) => s.toast);
  const [editOpen, setEditOpen] = useState(false);
  const [text, setText] = useState('');
  const [showDay, setShowDay] = useState(false);

  const own = guide?.sections.find((s) => s.taskId === task.id);
  const others = guide?.sections.filter((s) => s.taskId !== task.id) ?? [];

  const openEditor = () => { setText(own?.body ?? ''); setEditOpen(true); };

  const save = async () => {
    if (!text.trim()) { toast('Write or paste the guide first'); return; }
    try {
      await saveTaskGuide(day.n, task.id, text);
      setEditOpen(false);
      toast('Guide saved');
    } catch (e) {
      toast(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="c-reveal mt-2.5 pt-2.5 border-t border-line">
      {own ? (
        <CopyZone><RenderMd text={own.body} /></CopyZone>
      ) : (
        <p className="text-[13px] text-muted">No guide for this task yet.</p>
      )}

      <div className="flex flex-wrap gap-2 mt-2">
        <button className="c-pill" onClick={openEditor}>
          <Pencil size={12} /> {own ? 'Edit guide' : 'Add guide'}
        </button>
        {others.length > 0 && (
          <button className="c-pill" onClick={() => setShowDay((v) => !v)}>
            {showDay ? 'Hide other notes' : 'Other notes for today'}
          </button>
        )}
      </div>

      {showDay && others.map((s) => (
        <div key={s.id} className="mt-3">
          <h4 className="font-semibold text-[14px]">{s.title}</h4>
          <CopyZone><RenderMd text={s.body} /></CopyZone>
        </div>
      ))}

      <Drawer open={editOpen} title="Guide for this task" onClose={() => setEditOpen(false)}>
        <p className="text-[13px] text-muted mb-2">{task.title}</p>
        <textarea
          className="input font-mono text-[12.5px] leading-relaxed"
          rows={12}
          placeholder="Step 1: …"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex gap-2 mt-3">
          <button className="btn flex-1" onClick={() => setEditOpen(false)}>Cancel</button>
          <button className="btn btn-primary flex-1" onClick={() => void save()}>Save guide</button>
        </div>
      </Drawer>
    </div>
  );
}
