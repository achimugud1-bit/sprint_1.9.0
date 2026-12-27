import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BookOpen, Download, RefreshCw, Upload } from 'lucide-react';
import { useStore } from '../../../store/useStore';
import { dayByN } from '../../../data/plan/days';
import { backupNow, importBackup, lastAutoBackupIssue, lastBackupAt } from '../../../lib/backup';
import { MAX_BACKUP_BYTES } from '../../../lib/backupFormat';
import { pickFile } from '../../../lib/fileQueue';
import { CloudSyncError, clearSupabase, getSupabaseConfigurationError, getSupabaseProjectUrl, isConfigured, saveSupabase, signOutNow } from '../../../lib/supabase';
import { getSyncStatus, runSync, subscribeSyncStatus } from '../../../lib/sync';
import Drawer from '../../../shared/components/Drawer';

/** More — the preview's fifth tab: ritual / evidence / settings menu, backup, cloud sync. */
export default function More() {
  const navigate = useNavigate();
  const evidence = useStore((s) => s.evidence);
  const rituals = useStore((s) => s.rituals);
  const selectedDay = useStore((s) => s.selectedDay);
  const toast = useStore((s) => s.toast);
  const authEmail = useStore((s) => s.authEmail);
  const report = useSyncExternalStore(subscribeSyncStatus, getSyncStatus);
  const guides = useStore((s) => s.guides);

  const [lastBackup, setLastBackup] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [autoBackupIssue, setAutoBackupIssue] = useState<string | null>(null);
  const [restoreSummary, setRestoreSummary] = useState<string[]>([]);
  const [supOpen, setSupOpen] = useState(false);
  const [supUrl, setSupUrl] = useState('');
  const [supKey, setSupKey] = useState('');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const refresh = async () => {
    try {
      const [last, issue] = await Promise.all([lastBackupAt(), lastAutoBackupIssue()]);
      setLastBackup(last);
      setAutoBackupIssue(issue);
    } catch {
      setAutoBackupIssue('Could not verify backup status on this device.');
    } finally {
      setLoaded(true);
    }
  };
  useEffect(() => { void refresh(); }, []);

  const week = dayByN(selectedDay).week;
  const ritualSaved = rituals.some((r) => r.week === week);
  const configured = isConfigured();
  const configError = getSupabaseConfigurationError();
  const syncing = report.state === 'syncing';
  const syncLabel = configError ? 'Setup issue' : !configured ? 'Off'
    : report.state === 'error' ? 'Needs attention' : report.state === 'offline' ? 'Offline'
      : syncing ? 'Syncing' : report.state === 'ok' ? (report.pending ? 'Waiting' : 'Up to date')
        : authEmail ? 'Ready' : 'Sign in';

  const stale = loaded && (lastBackup === null || Date.now() - lastBackup > 7 * 86400000);
  const backupLine = !loaded
    ? '…'
    : lastBackup === null
      ? 'No backup yet. Make one now.'
      : stale
        ? `Last backup ${Math.max(1, Math.round((Date.now() - lastBackup) / 86400000))} days ago — make a new one.`
        : `Backup from ${new Date(lastBackup).toLocaleString()} ✓`;

  const doExport = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    try { await backupNow(); await refresh(); }
    finally { setBackupBusy(false); }
  };

  const openSetup = () => {
    setSupUrl(getSupabaseProjectUrl());
    setSupKey('');
    setSetupError(null);
    setSupOpen(true);
  };
  const closeSetup = () => { setSupKey(''); setSupOpen(false); };
  const updateSetup = (clear: boolean) => {
    setSetupError(null);
    try {
      if (clear) clearSupabase();
      else saveSupabase(supUrl, supKey);
      setSignOutError(null);
      closeSetup();
      toast(clear ? 'Cloud sync disconnected — local data kept' : 'Cloud setup saved');
      if (!clear) navigate('/login');
    } catch (error) {
      setSupKey('');
      setSetupError(error instanceof CloudSyncError ? error.message : 'Could not save cloud settings. Try again.');
    }
  };
  const signOut = async () => {
    setSignOutError(null);
    setSigningOut(true);
    const error = await signOutNow();
    setSigningOut(false);
    if (error) setSignOutError(error);
    else toast('Signed out on this device — local data kept');
  };

  const doImport = async () => {
    if (backupBusy) return;
    setRestoreSummary([]);
    setBackupBusy(true);
    try {
      const file = await pickFile('application/json,.json');
      if (!file) return;
      if (file.size > MAX_BACKUP_BYTES) {
        toast('That backup is too large to import safely on this device. Keep the original file.');
        return;
      }
      const result = await importBackup(await file.text());
      if (!result.ok) { toast(result.error); return; }
      const details = [`Restored ${result.imported} records. Skipped ${result.skipped} that were already up to date.`];
      if (result.restoredFiles) details.push(`Restored ${result.restoredFiles} evidence files.`);
      if (result.missingFiles) details.push(`${result.missingFiles} evidence files were not in this backup. Check your synced or separately saved copies.`);
      if (result.chatsImported) details.push(`Restored ${result.chatsImported} Thiã chats.`);
      if (result.chatsSkipped) details.push(`Skipped ${result.chatsSkipped} Thiã chats. Existing chats were kept.`);
      if (result.warning) details.push(result.warning);
      setRestoreSummary(details);
      toast(result.missingFiles ? 'Backup imported; some evidence files were not available.' : 'Backup imported');
    } catch (e) {
      toast(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* header */}
      <div className="c-top">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-[22px] leading-tight">More</h1>
          <div className="c-sub">Sprint Command {__APP_VERSION__} · Guides, AI and sync</div>
        </div>
      </div>

      {/* menu */}
      <div className="c-card c-tight">
        <Link to="/ritual" className="c-row !no-underline !text-inherit">
          <div className="c-t">
            <b>Sunday ritual</b>
            <small>Week {week} review, 20 minutes{ritualSaved ? ' · saved ✓' : ''}</small>
          </div>
          <span className="c-chev">›</span>
        </Link>
        <Link to="/evidence" className="c-row !no-underline !text-inherit">
          <div className="c-t">
            <b>Evidence</b>
            <small>{evidence.length ? `${evidence.length} evidence ${evidence.length === 1 ? 'record' : 'records'} · see filing status` : 'No evidence attached'}</small>
          </div>
          <span className="c-chev">›</span>
        </Link>
        <Link to="/guide" className="c-row !no-underline !text-inherit">
          <div className="c-t">
            <b>Today's guide</b>
            <small>
              Day {selectedDay} · {guides[selectedDay] ? `${guides[selectedDay].sections.length} step-by-step sections` : 'no guide yet — add one'}
            </small>
          </div>
          <span className="c-chev">›</span>
        </Link>
        <Link to="/settings" className="c-row !no-underline !text-inherit">
          <div className="c-t">
            <b>Folder names and sound</b>
            <small>Settings</small>
          </div>
          <span className="c-chev">›</span>
        </Link>
      </div>

      {/* backup */}
      <div className="c-card">
        <h3 className="font-semibold text-[15px]">Backup</h3>
        <div className={`text-[12.5px] mt-1 mb-2.5 ${stale ? 'text-amber' : loaded && lastBackup !== null ? 'text-green' : 'text-amber'}`}>
          {backupLine}
        </div>
        <p className="text-[12px] text-muted mb-2.5">
          The backup includes sprint records, Thiã chats as text, and evidence files still saved in the app.
          It does not include chat images, sign-in keys, or folder links. Cloud-only files and older backups may contain records without files.
          The phone tries to save a daily copy in Documents/SprintCommand; export manually before switching devices.
        </p>
        <div className="c-two">
          <button className="c-btn p" disabled={backupBusy} onClick={() => void doExport()}>
            <span className="inline-flex items-center gap-1.5 justify-center"><Download size={14} /> Export backup</span>
          </button>
          <button className="c-btn" disabled={backupBusy} onClick={() => void doImport()}>
            <span className="inline-flex items-center gap-1.5 justify-center"><Upload size={14} /> Import backup</span>
          </button>
        </div>
        {autoBackupIssue && <p role="status" className="mt-2 text-xs text-amber">{autoBackupIssue}</p>}
        {backupBusy && <p role="status" className="mt-2 text-xs text-muted">Working with your backup…</p>}
        {!!restoreSummary.length && <div role="status" className="mt-2 text-xs text-muted">
          {restoreSummary.map((line) => <p key={line}>{line}</p>)}
        </div>}
      </div>

      {/* cloud sync */}
      <div className="c-card">
        <div className="c-between">
          <div className="c-t">
            <b>Cloud sync</b>
            <small className="break-all">
              {authEmail && configured ? `Signed in as ${authEmail}`
                : configured ? 'Configured — sign in to sync' : 'Cloud sync is optional; your data is available offline.'}
            </small>
          </div>
          <span className={`c-pill ${syncLabel === 'Off' ? '' : syncLabel === 'Up to date' ? 'g' : 'a'}`}>
            {syncLabel}
          </span>
        </div>
        <div className="text-[12px] mt-2 space-y-1" aria-live="polite">
          {configError ? <p className="text-danger">Setup: {configError}</p>
            : configured && report.message && (
              <p className={report.state === 'error' ? 'text-danger' : 'text-muted'}>
                {report.state === 'error' ? 'Sync paused: ' : ''}{report.message}
              </p>
            )}
          {signOutError && <p className="text-danger">Sign-out: {signOutError}</p>}
          {(configured || report.pending > 0) && (
            <p className="text-muted">{report.pending} waiting to sync</p>
          )}
          {configured && <p className="text-muted">
            Last successful sync: {report.lastSuccess === null ? 'Not yet' : new Date(report.lastSuccess).toLocaleString()}
          </p>}
        </div>
        {configured && (authEmail || report.state === 'error') && (
          <button
            className="c-btn p w-full mt-2.5"
            disabled={syncing || signingOut}
            onClick={() => void runSync()}
          >
            <span className="inline-flex items-center gap-1.5 justify-center">
              <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
              {syncing ? 'Syncing…' : report.state === 'error' || report.state === 'offline' ? 'Retry sync' : 'Sync now'}
            </span>
          </button>
        )}
        {configured && <p className="text-[12px] text-muted mt-2">
          Use the same Supabase project and account on both devices. This device keeps its local data when you sign out.
        </p>}
        <div className="c-two mt-2.5">
          {configured && (authEmail ? (
            <button className="c-btn" disabled={signingOut} onClick={() => void signOut()}>
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          ) : (
            <button className="c-btn p" onClick={() => navigate('/login')}>Sign in</button>
          ))}
          <button className={configured ? 'c-btn' : 'c-btn p'} onClick={openSetup}>
            {configured || configError ? 'Edit cloud setup' : 'Set up cloud sync'}
          </button>
        </div>
      </div>

      <Drawer open={supOpen} title="Cloud sync (Supabase)" onClose={closeSetup}>
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); updateSetup(false); }}>
          <div><label className="label" htmlFor="cloud-url">Project URL</label>
            <input className="input" id="cloud-url" inputMode="url" value={supUrl} onChange={(e) => setSupUrl(e.target.value)} placeholder="https://xxxx.supabase.co" /></div>
          <div><label className="label" htmlFor="cloud-key">Public publishable or anon key</label>
            <input className="input" id="cloud-key" type="password" autoComplete="off" value={supKey} onChange={(e) => setSupKey(e.target.value)} placeholder="sb_publishable_…" /></div>
          <p className="text-[11px] text-muted">
            Use your project’s public key only. Never paste a secret or service_role key.
          </p>
          {setupError && <p className="text-[12px] text-danger" role="alert">{setupError}</p>}
          <div className="flex gap-2 justify-end flex-wrap">
            {(configured || configError) && (
              <button type="button" className="btn mr-auto" onClick={() => updateSetup(true)}>Disconnect</button>
            )}
            <button type="button" className="btn" onClick={closeSetup}>Cancel</button>
            <button type="submit" className="btn btn-primary">Save</button>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
