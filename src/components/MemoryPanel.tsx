import { useEffect, useState } from 'react';
import {
  clearStore, correctItem, forgetItem, MemoryError, readStore, rememberStated, writeStore, type MemoryItem, type MemoryStore,
} from '../lib/memory';
import { resolveMemoryScope } from '../lib/memoryService';

interface Props {
  enabled: boolean;
  onToggle: () => void;
  toast: (text: string) => void;
}

const LABEL: Record<MemoryItem['kind'], string> = {
  preference: 'Preferences',
  project: 'Project notes',
  research: 'Earlier research (not re-checked)',
  task: 'Tasks',
};

function reason(err: unknown): string {
  return err instanceof MemoryError ? err.message : 'Memory could not be updated. Nothing was changed.';
}

/** Review, correct, delete and add memory. Each change is shown only after it is read back from storage. */
export default function MemoryPanel({ enabled, onToggle, toast }: Props) {
  const [scope, setScope] = useState<string | null>(null);
  const [store, setStore] = useState<MemoryStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [draft, setDraft] = useState('');
  const [draftKind, setDraftKind] = useState<'preference' | 'project'>('preference');
  const [draftProject, setDraftProject] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const s = await resolveMemoryScope();
      setScope(s);
      setStore(readStore(s));
      setError(null);
    } catch (err) {
      setError(reason(err));
    }
  };

  useEffect(() => { void load(); }, []);

  /** Write, then reload from storage. Returns false (with a message) when the write was not verified. */
  const change = async (apply: (current: MemoryStore) => MemoryStore, done: string): Promise<boolean> => {
    if (!scope || !store) return false;
    setBusy(true);
    try {
      const fresh = readStore(scope);
      writeStore(scope, apply(fresh));
      setStore(readStore(scope));
      toast(done);
      return true;
    } catch (err) {
      toast(reason(err));
      try { setStore(readStore(scope)); } catch { /* keep the message above */ }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const id = editing.id;
    const text = editing.text;
    const ok = await change((s) => correctItem(s, id, text, Date.now()), 'Memory updated');
    if (ok) setEditing(null);
  };

  const remove = (item: MemoryItem) => {
    if (!window.confirm(`Delete this memory?\n\n“${item.text}”`)) return;
    void change((s) => forgetItem(s, item.id), 'Memory deleted');
  };

  const clearAll = () => {
    if (!window.confirm('Clear all saved memory on this device for this account? This cannot be undone.')) return;
    void change(() => clearStore(), 'All memory cleared');
  };

  const addNote = async () => {
    if (!scope || !store) return;
    try {
      const preview = rememberStated(store, { kind: draftKind, text: draft, project: draftProject }, Date.now());
      if (preview.action === 'unchanged') { toast('Already in memory'); return; }
    } catch (err) {
      toast(reason(err));
      return;
    }
    const ok = await change((s) => rememberStated(s, { kind: draftKind, text: draft, project: draftProject }, Date.now()).store, 'Saved to memory');
    if (ok) { setDraft(''); setDraftProject(''); }
  };

  const groups = (['preference', 'project', 'research', 'task'] as const).map((kind) => ({
    kind,
    items: (store?.items ?? []).filter((i) => i.kind === kind).sort((a, b) => b.updatedAt - a.updatedAt),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="card" aria-label="Memory">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display font-bold text-[15px]">Memory</h2>
          <div className="text-xs text-muted leading-relaxed">
            THIA remembers what you ask it to remember, plus sources it checked for you and unfinished tasks. Memory is saved on this device, for this account only. It is not synced to other devices.
          </div>
        </div>
        <button className={`btn ${enabled ? 'btn-primary' : ''}`} onClick={onToggle} aria-pressed={enabled}>
          {enabled ? 'Memory: on' : 'Memory: off'}
        </button>
      </div>
      {!enabled && <p className="text-xs text-muted mt-2">Memory is off. THIA will not use or save anything new. Your saved memory is kept until you clear it.</p>}

      {error && <p className="text-sm text-danger mt-3" role="alert">{error}</p>}

      {store && (
        <div className="mt-3 space-y-3">
          {groups.length === 0 && <p className="text-sm text-muted">Nothing is saved yet. Ask THIA to remember something, for example “remember that I prefer short replies”.</p>}
          {groups.map((g) => (
            <div key={g.kind}>
              <div className="text-xs font-semibold text-muted">{LABEL[g.kind]}</div>
              <ul className="space-y-2 mt-1">
                {g.items.map((item) => (
                  <li key={item.id} className="text-sm border-t border-line pt-2">
                    {editing?.id === item.id ? (
                      <div className="flex flex-col gap-2">
                        <textarea className="input text-[13px]" rows={2} value={editing.text} onChange={(e) => setEditing({ id: item.id, text: e.target.value })} aria-label="Edit memory" />
                        <div className="flex gap-2">
                          <button className="btn btn-primary" disabled={busy} onClick={() => void saveEdit()}>Save</button>
                          <button className="btn" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {item.project && <span className="text-xs text-muted">{item.project}: </span>}
                        <span>{item.text}</span>
                        <span className="block text-xs text-muted">
                          {item.kind === 'research' ? `Checked ${new Date(item.sources?.[0]?.retrievedAt ?? item.verifiedAt).toISOString().slice(0, 10)}`
                            : item.kind === 'task' ? `${item.state}, updated ${new Date(item.updatedAt).toISOString().slice(0, 10)}`
                              : `Stated ${new Date(item.verifiedAt).toISOString().slice(0, 10)}${item.durable ? '' : ' · temporary'}`}
                        </span>
                        <div className="flex gap-3 mt-1">
                          {item.kind !== 'task' && <button className="text-xs underline" disabled={busy} onClick={() => setEditing({ id: item.id, text: item.text })}>Edit</button>}
                          <button className="text-xs underline" disabled={busy} onClick={() => remove(item)}>Delete</button>
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}

          <div className="border-t border-line pt-3">
            <div className="text-xs font-semibold text-muted">Add a memory</div>
            <div className="flex flex-col gap-2 mt-1">
              <select className="input text-[13px]" value={draftKind} onChange={(e) => setDraftKind(e.target.value as 'preference' | 'project')} aria-label="Memory type">
                <option value="preference">Preference</option>
                <option value="project">Project note</option>
              </select>
              {draftKind === 'project' && (
                <input className="input text-[13px]" placeholder="Project name" value={draftProject} onChange={(e) => setDraftProject(e.target.value)} aria-label="Project name" />
              )}
              <textarea className="input text-[13px]" rows={2} placeholder="For example: I prefer replies in short bullet points." value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="New memory" />
              <button className="btn self-start" disabled={busy || !draft.trim() || (draftKind === 'project' && !draftProject.trim())} onClick={() => void addNote()}>Save memory</button>
            </div>
          </div>

          {(store.items.length > 0) && (
            <button className="btn" disabled={busy} onClick={clearAll}>Clear all memory</button>
          )}
        </div>
      )}
    </div>
  );
}
