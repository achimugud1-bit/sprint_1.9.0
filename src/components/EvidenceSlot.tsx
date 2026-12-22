import { useState } from 'react';
import { Check, FolderUp, Paperclip, X, Copy } from 'lucide-react';
import type { EvidenceSlot as Slot, Day } from '../data/types';
import { useStore } from '../store/useStore';
import { folderSupported, folderPermission, requestFolderPermission } from '../lib/folder';
import { pickFile, saveEvidence } from '../lib/fileQueue';

export default function EvidenceSlotView({ slot, day, taskId }: { slot: Slot; day: Day; taskId: string }) {
  const evidence = useStore((s) => s.evidence);
  const settings = useStore((s) => s.settings);
  const toast = useStore((s) => s.toast);
  const removeEvidence = useStore((s) => s.removeEvidence);
  const row = evidence.find((e) => e.id === slot.id);
  const [busy, setBusy] = useState(false);

  const onPick = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    try {
      if (folderSupported()) {
        const perm = await folderPermission();
        if (perm !== 'granted') {
          const ok = await requestFolderPermission();
          if (!ok) { toast('Folder permission needed to file evidence'); return; }
        }
      }
      const saved = await saveEvidence(
        {
          dayN: day.n, date: day.date, taskId, slotId: slot.id,
          folder: slot.folder, slug: slot.slug, accept: slot.accept,
          folderMap: settings.folderMap, rootName: settings.rootName,
        },
        file,
      );
      toast(saved.mode === 'folder' ? `Filed → ${saved.targetPath}` : 'Queued for laptop filing');
    } finally {
      setBusy(false);
    }
  };

  if (row) {
    return (
      <span className={`ev-slot ev-slot-filed max-w-full`}>
        {row.filed ? <Check size={11} className="shrink-0" /> : <FolderUp size={11} className="shrink-0 text-amber" />}
        <span className="truncate max-w-[210px] text-cream/85">{row.targetPath}</span>
        <button
          className="text-muted hover:text-cream shrink-0"
          title="Copy path"
          onClick={() => { void navigator.clipboard?.writeText(row.targetPath); toast('Path copied'); }}
        >
          <Copy size={11} />
        </button>
        <button className="text-muted hover:text-danger shrink-0" title="Remove" onClick={() => void removeEvidence(row.id)}>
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
