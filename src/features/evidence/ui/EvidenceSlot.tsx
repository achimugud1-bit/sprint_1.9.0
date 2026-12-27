import { useEffect, useState } from 'react';
import { Check, FolderUp, Paperclip, X, Copy } from 'lucide-react';
import type { EvidenceSlot as Slot, Day } from '../../../data/plan/types';
import { useStore } from '../../../store/useStore';
import { FOLDER_CHANGED, folderStatus } from '../../../lib/folder';
import { filedPathsFor, localEvidenceIds, pickFile, saveEvidence } from '../../../lib/fileQueue';

export default function EvidenceSlotView({ slot, day, taskId }: { slot: Slot; day: Day; taskId: string }) {
  const evidence = useStore((s) => s.evidence);
  const settings = useStore((s) => s.settings);
  const toast = useStore((s) => s.toast);
  const removeEvidence = useStore((s) => s.removeEvidence);
  const hydrate = useStore((s) => s.hydrate);
  const row = evidence.find((e) => e.id === slot.id) ?? evidence.find((e) => e.slotId === slot.id);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ row: NonNullable<typeof row>; path?: string; local: boolean } | null>(null);
  const current = checked?.row === row ? checked : null;
  const path = current?.path ?? row?.targetPath;

  useEffect(() => {
    if (!row) return;
    let active = true;
    let refreshId = 0;
    const refresh = async () => {
      const id = ++refreshId;
      const { destinationId } = await folderStatus();
      const [paths, localIds] = await Promise.all([
        filedPathsFor([row], destinationId).catch((): Record<string, string> => ({})),
        localEvidenceIds([row]).catch(() => new Set<string>()),
      ]);
      if (active && id === refreshId) setChecked({ row, path: Object.prototype.hasOwnProperty.call(paths, row.id) ? paths[row.id] : undefined, local: localIds.has(row.id) });
    };
    void refresh();
    window.addEventListener(FOLDER_CHANGED, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener(FOLDER_CHANGED, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [row]);

  const onPick = async (file: File | null, replace?: NonNullable<typeof row>) => {
    if (!file) return;
    if (replace && !window.confirm(`Replace “${replace.filename}” in this slot with “${file.name}”? Copies already filed to disk won’t be changed.`)) return;
    setBusy(true);
    try {
      const saved = await saveEvidence(
        {
          dayN: day.n, date: day.date, taskId, slotId: slot.id,
          folder: slot.folder, slug: slot.slug, accept: slot.accept,
          folderMap: settings.folderMap, rootName: settings.rootName,
        },
        file,
        undefined,
        { replace },
      );
      await hydrate();
      toast(saved.filed ? `Filed → ${saved.targetPath}` : saved.filingError
        ? `Saved on this device. Folder filing failed: ${saved.filingError}` : 'Saved on this device; queued for filing.');
    } catch (error) {
      toast(`Could not attach evidence: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  if (row) {
    return (
      <span className={`ev-slot ev-slot-filed max-w-full`}>
        {current?.path ? <Check size={11} className="shrink-0" aria-label="Filed here" /> : <FolderUp size={11} className="shrink-0 text-amber" aria-label="Evidence not verified in the linked folder" />}
        <span className="truncate max-w-[210px] text-cream/85">{path}</span>
        {current && !current.path && !current.local && !row.storagePath && <span className="text-amber shrink-0">File missing</span>}
        <button
          className="text-muted hover:text-cream shrink-0"
          title="Copy path"
          onClick={() => { if (path) { void navigator.clipboard?.writeText(path); toast('Path copied'); } }}
        >
          <Copy size={11} />
        </button>
        <button className="text-muted hover:text-cream shrink-0" disabled={busy} title="Replace evidence" onClick={async () => {
          await onPick(await pickFile(slot.accept), row);
        }}>{busy ? 'saving…' : 'Replace'}</button>
        <button className="text-muted hover:text-danger shrink-0" disabled={busy} title="Remove evidence" aria-label="Remove evidence" onClick={() => {
          if (window.confirm(`Remove “${row.filename}” from this slot? Local attachment bytes may be lost. Files already filed to disk won’t be changed.`)) void removeEvidence(row.id);
        }}>
          <X size={11} />
        </button>
      </span>
    );
  }

  return (
    <button
      className="ev-slot ev-slot-open"
      disabled={busy}
      title={slot.label}
      onClick={async () => {
        const f = await pickFile(slot.accept);
        await onPick(f);
      }}
    >
      <Paperclip size={11} className="shrink-0" />
      <span className="truncate max-w-[230px]">{slot.label}{slot.optional ? ' (optional)' : ''}</span>
      <span className="text-green shrink-0">{busy ? 'saving…' : 'attach'}</span>
    </button>
  );
}
