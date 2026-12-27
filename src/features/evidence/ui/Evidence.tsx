import { Download, FolderOpen, Link2, RefreshCw, CheckCircle2, CircleDashed } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../../../store/useStore';
import { DAYS } from '../../../data/plan/days';
import { FOLDER_KEYS } from '../../../data/plan/planConstants';
import {
  FOLDER_CHANGED, folderSupported, folderStatus, linkFolder, requestFolderPermission, unlinkFolder, type FolderStatus,
} from '../../../lib/folder';
import { downloadEvidence, evidenceFolderKey, filedPathsFor, filePendingUploads, isNative, lastFilingResult, localEvidenceIds, wasHistoricallyFiled, type FilingResult } from '../../../lib/fileQueue';
import type { EvidenceRow } from '../../../lib/db';

const allSlots = DAYS.flatMap((d) => d.tasks.flatMap((t) => (t.evidence ?? []).map((s) => ({ day: d, slot: s }))));
const requiredSlots = allSlots.filter((x) => !x.slot.optional);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function EvidenceScreen() {
  const navigate = useNavigate();
  const evidence = useStore((s) => s.evidence);
  const folderMap = useStore((s) => s.settings.folderMap);
  const toast = useStore((s) => s.toast);
  const [folder, setFolder] = useState<FolderStatus | null>(null);
  const [checked, setChecked] = useState<{ rows: EvidenceRow[]; paths: Record<string, string>; local: Set<string> } | null>(null);
  const current = checked?.rows === evidence ? checked : null;
  const filedPaths = current?.paths ?? {};
  const native = isNative();
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [result, setResult] = useState<FilingResult | null>(null);

  useEffect(() => {
    let active = true;
    let refreshId = 0;
    const refresh = async () => {
      const current = ++refreshId;
      const status = await folderStatus();
      const [paths, local] = await Promise.all([
        filedPathsFor(evidence, status.destinationId).catch(() => ({})),
        localEvidenceIds(evidence).catch(() => new Set<string>()),
      ]);
      if (active && current === refreshId) {
        setFolder(status);
        setChecked({ rows: evidence, paths, local });
        setResult(lastFilingResult(status.destinationId));
      }
    };
    void refresh();
    window.addEventListener(FOLDER_CHANGED, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener(FOLDER_CHANGED, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [evidence]);

  const filedHere = (row: EvidenceRow) => Object.prototype.hasOwnProperty.call(filedPaths, row.id);
  const noCopy = (row: EvidenceRow) => !!current && !filedHere(row) && !current.local.has(row.id) && !row.storagePath;
  const missing = requiredSlots.filter((x) => !evidence.some((e) => (e.id === x.slot.id || e.slotId === x.slot.id) && !noCopy(e)));
  const filed = evidence.filter(filedHere);
  const pending = evidence.filter((e) => !filedHere(e));
  const historical = pending.filter(wasHistoricallyFiled);
  const queued = pending.filter((e) => !wasHistoricallyFiled(e) && !noCopy(e)).length;

  const onLink = async () => {
    try {
      const name = await linkFolder(folderMap);
      setResult(null);
      toast(`Linked folder: ${name}`);
    } catch (error) {
      if ((error as { name?: string })?.name !== 'AbortError') toast(`Could not link folder: ${errorMessage(error)}`);
    }
  };

  const onUnlink = async () => {
    try { await unlinkFolder(); setResult(null); toast('Folder unlinked'); }
    catch (error) { toast(`Could not unlink folder: ${errorMessage(error)}`); }
  };

  const onFilePending = async (includeHistorical = false) => {
    setBusy(true);
    setResult(null);
    try {
      const res = await filePendingUploads(folderMap, { includeHistorical });
      setResult(res);
      const messages = [
        res.filed ? `Filed ${res.filed} file${res.filed === 1 ? '' : 's'} here` : '',
        res.awaitingUpload ? `${res.awaitingUpload} waiting for a local or cloud copy` : '',
        res.errors.length ? `${res.errors.length} could not be filed` : '',
      ].filter(Boolean);
      toast(res.status !== 'granted' ? 'Grant write access to the linked folder first.' : messages.join(' · ')
        || (res.skippedHistorical ? 'Previously filed records were left as-is.' : 'Nothing pending to file here.'));
    } catch (err) { toast(`Could not file evidence: ${errorMessage(err)}`); }
    finally { setBusy(false); }
  };

  const onDownload = async (row: EvidenceRow) => {
    setDownloading(row.id);
    try {
      const result = await downloadEvidence(row);
      if (result === 'shared') toast('Evidence handed to Android sharing. Check your destination to confirm it was saved.');
      else if (result === 'downloaded') toast('Evidence download started.');
      else toast('Evidence sharing cancelled.');
    } catch (error) { toast(`Could not export evidence: ${errorMessage(error)}`); }
    finally { setDownloading(null); }
  };

  return (
    <div className="space-y-4">
      <div className="c-top">
        <div className="flex items-center gap-1.5 min-w-0">
          <button className="c-back" onClick={() => navigate('/more')} aria-label="Back to More">‹</button>
          <h1 className="font-display font-bold text-[22px] leading-tight">Evidence</h1>
        </div>
      </div>
      <div className="card">
        <div className="flex items-center gap-2 flex-wrap">
          <button className="btn" onClick={() => void onLink()} disabled={!folderSupported() || busy}>
            <Link2 size={14} /> {folder?.name ? 'Change folder' : 'Link folder'}
          </button>
          {folder?.name && <button className="btn" onClick={() => void onUnlink()} disabled={busy}>Unlink</button>}
          {folder?.name && (folder.permission === 'prompt' || folder.permission === 'denied') && (
            <button className="btn" onClick={() => void requestFolderPermission().then((ok) => {
              if (!ok) toast('Write access was not granted. Try linking the folder again or use Download.');
            })}>Restore write access</button>
          )}
          <button className="btn btn-primary" onClick={() => void onFilePending()} disabled={busy || folder?.permission !== 'granted'}>
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> File pending
          </button>
        </div>
        <p className="text-xs text-muted mt-2">
          {folder?.name ? <><span className="font-mono text-cream">{folder.name}</span> · {folder.permission === 'granted' ? 'write access granted' : 'write access not verified'}</>
            : folder ? 'No folder linked on this device' : 'Checking local folder…'} · {filed.length} filed here · {queued} queued · {missing.length} required files missing.
        </p>
        {native ? <p className="text-xs text-amber mt-1">Use Save or share to export a copy from Android. Folder linking is available in supported browsers.</p>
          : !folderSupported() && <p className="text-xs text-amber mt-1">This browser cannot link folders. Use Download to export a copy under its evidence filename.</p>}
        {result && (result.awaitingUpload > 0 || result.errors.length > 0) && (
          <div className="text-xs text-amber mt-2" role="status">
            {result.awaitingUpload > 0 && <p>{result.awaitingUpload} file(s) awaiting upload or access to the cloud copy.</p>}
            {result.errors.map((error) => <p key={error.id}>{error.filename}: {error.message}</p>)}
          </div>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {FOLDER_KEYS.map((key) => {
          const fFiled = filed.filter((e) => evidenceFolderKey(e, folderMap) === key);
          const fMissing = missing.filter((x) => x.slot.folder === key);
          return (
            <div key={key} className="card">
              <div className="flex items-center gap-2 min-w-0">
                <FolderOpen size={15} className="text-amber shrink-0" />
                <span className="font-mono text-sm truncate">{folderMap?.[key] || key}</span>
                <span className={`chip !text-[10px] ml-auto ${fMissing.length ? 'border-amber/50 text-amber' : 'border-green/50 text-green'}`}>
                  {fMissing.length ? `${fMissing.length} missing` : 'complete'}
                </span>
              </div>
              <div className="mt-2 space-y-1">
                {fFiled.slice(0, 6).map((e) => (
                  <div key={e.id} className="flex items-center gap-1.5 text-[11px] font-mono text-green">
                    <CheckCircle2 size={11} className="shrink-0" /> <span className="truncate" title={filedPaths[e.id]}>{filedPaths[e.id]}</span>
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
          <h2 className="font-display font-bold mb-2 text-amber">Not verified in this folder</h2>
          <div className="space-y-1">
            {pending.map((e) => {
              const missingCopy = noCopy(e);
              return (
                <div key={e.id} className="text-[11px] flex items-center gap-2">
                  <span className="font-mono min-w-0 break-all flex-1">{e.filename}{wasHistoricallyFiled(e) && <span className="text-muted"> · previously filed</span>}
                    {missingCopy && <span className="text-amber"> · no local or cloud copy known</span>}
                  </span>
                  <button className="btn shrink-0" disabled={missingCopy || downloading !== null} onClick={() => void onDownload(e)}>
                    <Download size={13} /> {downloading === e.id ? 'Preparing…' : native ? 'Save or share' : 'Download'}
                  </button>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-muted mt-2">Exporting a copy doesn’t mark evidence as filed. {!native && 'File pending writes copies into the linked folder.'}</p>
          {historical.length > 0 && <>
            <p className="text-xs text-muted mt-2">Older records filed elsewhere aren’t copied here by default. Use the button below to include them. Existing files won’t be moved.</p>
            <button className="btn mt-2" onClick={() => void onFilePending(true)} disabled={busy || folder?.permission !== 'granted'}>
              Include previously filed records
            </button>
          </>}
        </div>
      )}
    </div>
  );
}
