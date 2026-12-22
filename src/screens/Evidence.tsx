import { FolderOpen, Link2, RefreshCw, CheckCircle2, CircleDashed } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store/useStore';
import { DAYS } from '../data/days';
import { FOLDER_KEYS } from '../data/planConstants';
import {
  folderSupported, folderPermission, linkFolder, linkedRootName, requestFolderPermission, unlinkFolder,
} from '../lib/folder';
import { filePendingUploads } from '../lib/fileQueue';

export default function EvidenceScreen() {
  const navigate = useNavigate();
  const evidence = useStore((s) => s.evidence);
  const settings = useStore((s) => s.settings);
  const patchSettings = useStore((s) => s.patchSettings);
  const hydrate = useStore((s) => s.hydrate);
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);

  // all slots across 84 days
  const allSlots = DAYS.flatMap((d) => d.tasks.flatMap((t) => (t.evidence ?? []).map((s) => ({ day: d, slot: s, task: t }))));
  const required = allSlots.filter((x) => !x.slot.optional);
  const missing = required.filter((x) => !evidence.some((e) => e.id === x.slot.id));
  const filed = evidence.filter((e) => e.filed);
  const pending = evidence.filter((e) => !e.filed);

  const byFolder = (folder: string) => {
    const name = settings.folderMap[folder] ?? folder;
    return {
      filed: filed.filter((e) => e.targetPath.includes(`/${name}/`)),
      missing: missing.filter((x) => x.slot.folder === folder),
    };
  };

  const onLink = async () => {
    if (!folderSupported()) { toast('This browser has no folder API — downloads will be used'); return; }
    try {
      const name = await linkFolder();
      await patchSettings({ rootName: name });
      toast(`Linked folder: ${name}`);
    } catch { toast('Folder picker cancelled'); }
  };

  const onUnlink = async () => {
    await unlinkFolder();
    toast('Folder unlinked');
  };

  const onFilePending = async () => {
    setBusy(true);
    try {
      const perm = await folderPermission();
      if (perm === 'prompt') {
        const ok = await requestFolderPermission();
        if (!ok) { toast('Permission denied'); return; }
      }
      const res = await filePendingUploads(settings.folderMap, settings.rootName);
      await hydrate();
      toast(res.filed ? `Filed ${res.filed} file(s)` : 'Nothing pending to file');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* header */}
      <div className="c-top">
        <div className="flex items-center gap-1.5 min-w-0">
          <button className="c-back" onClick={() => navigate('/more')} aria-label="Back to More">‹</button>
          <h1 className="font-display font-bold text-[22px] leading-tight">Evidence</h1>
        </div>
      </div>
      <div className="card">
        <div className="flex items-center gap-2 flex-wrap">
          <button className="btn" onClick={() => void onLink()} disabled={!folderSupported()}>
            <Link2 size={14} /> {settings.rootName ? 'Change folder' : 'Link folder'}
          </button>
          {settings.rootName && <button className="btn" onClick={() => void onUnlink()}>Unlink</button>}
          <button className="btn btn-primary" onClick={() => void onFilePending()} disabled={busy}>
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> File pending →
          </button>
        </div>
        <p className="text-xs text-muted mt-2">
          Root <span className="font-mono text-cream">{settings.rootName || 'sprint'}</span> ·
          {filed.length} filed · {pending.length} queued · {missing.length} required slots missing.
        </p>
        {!folderSupported() && (
          <p className="text-xs text-amber mt-1">File System Access API unavailable — evidence falls back to downloads with the correct filename.</p>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {FOLDER_KEYS.map((f) => {
          const { filed: fFiled, missing: fMissing } = byFolder(f);
          return (
            <div key={f} className="card">
              <div className="flex items-center gap-2">
                <FolderOpen size={15} className="text-amber" />
                <span className="font-mono text-sm">{settings.folderMap[f] ?? f}</span>
                <span className={`chip !text-[10px] ml-auto ${fMissing.length ? 'border-amber/50 text-amber' : 'border-green/50 text-green'}`}>
                  {fMissing.length ? `${fMissing.length} missing` : 'complete'}
                </span>
              </div>
              <div className="mt-2 space-y-1">
                {fFiled.slice(0, 6).map((e) => (
                  <div key={e.id} className="flex items-center gap-1.5 text-[11px] font-mono text-green">
                    <CheckCircle2 size={11} /> <span className="truncate">{e.targetPath}</span>
                  </div>
                ))}
                {fFiled.length > 6 && <div className="text-[11px] text-muted">+{fFiled.length - 6} more</div>}
                {fMissing.slice(0, 5).map(({ day, slot }) => (
                  <div key={slot.id} className="flex items-center gap-1.5 text-[11px] font-mono text-muted">
                    <CircleDashed size={11} /> D{day.n} {slot.label}
                  </div>
                ))}
                {fMissing.length > 5 && <div className="text-[11px] text-muted">+{fMissing.length - 5} more missing</div>}
              </div>
            </div>
          );
        })}
      </div>

      {pending.length > 0 && (
        <div className="card border-amber/50">
          <h2 className="font-display font-bold mb-2 text-amber">Queued for laptop filing</h2>
          <div className="space-y-1">
            {pending.map((e) => (
              <div key={e.id} className="text-[11px] font-mono flex gap-2">
                <span className="text-muted">{new Date(e.createdAt).toLocaleString()}</span>
                <span>{e.targetPath}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted mt-2">These will be written into the linked folder when you tap “File pending →” on a device with folder access.</p>
        </div>
      )}
    </div>
  );
}
