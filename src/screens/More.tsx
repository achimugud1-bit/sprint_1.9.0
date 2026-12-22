import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BookOpen, Download, RefreshCw, Upload } from 'lucide-react';
import { useStore } from '../store/useStore';
import { dayByN } from '../data/days';
import { backupNow, importBackup, lastBackupAt } from '../lib/backup';
import { pickFile } from '../lib/fileQueue';
import { isConfigured, saveSupabase, clearSupabase, signOutNow } from '../lib/supabase';
import { flushOutbox, pullRemote } from '../lib/sync';
import Drawer from '../components/Drawer';

/** More — the preview's fifth tab: ritual / evidence / settings menu, backup, cloud sync. */
export default function More() {
  const navigate = useNavigate();
  const evidence = useStore((s) => s.evidence);
  const rituals = useStore((s) => s.rituals);
  const selectedDay = useStore((s) => s.selectedDay);
  const toast = useStore((s) => s.toast);
  const hydrate = useStore((s) => s.hydrate);
  const authEmail = useStore((s) => s.authEmail);
  const bumpSb = useStore((s) => s.bumpSb);
  const guides = useStore((s) => s.guides);

  const [lastBackup, setLastBackup] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [supOpen, setSupOpen] = useState(false);
  const [supUrl, setSupUrl] = useState('');
  const [supKey, setSupKey] = useState('');
  const [, setSynced] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refresh = async () => { setLastBackup(await lastBackupAt()); setLoaded(true); };
  useEffect(() => { void refresh(); }, []);

  const week = dayByN(selectedDay).week;
  const ritualSaved = rituals.some((r) => r.week === week);
  const pending = evidence.filter((e) => !e.filed).length;
  const configured = isConfigured();

  const stale = loaded && (lastBackup === null || Date.now() - lastBackup > 7 * 86400000);
  const backupLine = !loaded
    ? '…'
    : lastBackup === null
      ? 'No backup yet. Make one now.'
      : stale
        ? `Last backup ${Math.max(1, Math.round((Date.now() - lastBackup) / 86400000))} days ago — make a new one.`
        : `Backup from ${new Date(lastBackup).toLocaleString()} ✓`;

  const doExport = async () => { await backupNow(); await refresh(); };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const pushed = await flushOutbox();
      await pullRemote();
      await hydrate();
      toast(pushed > 0 ? `Synced ✓ ${pushed} change(s) pushed` : 'Synced ✓ up to date');
    } catch (e) {
      toast(`Sync failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSyncing(false);
    }
  };

  const doImport = async () => {
    const f = await pickFile('application/json,.json');
    if (!f) return;
    try {
      const res = await importBackup(await f.text());
      if (res.ok) toast(`Restored ${res.imported} item(s), skipped ${res.skipped} that were already up to date`);
      else toast(res.error);
    } catch (e) {
      toast(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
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
            <small>{pending > 0 ? `${pending} file${pending > 1 ? 's' : ''} waiting to be filed` : 'Nothing waiting to be filed'}</small>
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
          The phone app also saves a copy once a day in Documents/SprintCommand.
        </p>
        <div className="c-two">
          <button className="c-btn p" onClick={() => void doExport()}>
            <span className="inline-flex items-center gap-1.5 justify-center"><Download size={14} /> Export backup</span>
          </button>
          <button className="c-btn" onClick={() => void doImport()}>
            <span className="inline-flex items-center gap-1.5 justify-center"><Upload size={14} /> Import backup</span>
          </button>
        </div>
      </div>

      {/* cloud sync */}
      <div className="c-card">
        <div className="c-between">
          <div className="c-t">
            <b>Cloud sync</b>
            <small>
              {!configured
                ? 'Not connected — works offline without it'
                : authEmail
                  ? `Signed in as ${authEmail}`
                  : 'Configured — sync paused until you sign in'}
            </small>
          </div>
          <span className={`c-pill ${configured ? (authEmail ? 'g' : 'a') : ''}`}>
            {!configured ? 'Off' : authEmail ? 'On' : 'Paused'}
          </span>
        </div>
        {configured && authEmail && (
          <button
            className="c-btn p w-full mt-2.5"
            disabled={syncing}
            onClick={() => void syncNow()}
          >
            <span className="inline-flex items-center gap-1.5 justify-center">
              <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
              {syncing ? 'Syncing…' : 'Sync now'}
            </span>
          </button>
        )}
        <div className="c-two mt-2.5">
          {!configured ? (
            <button className="c-btn p" onClick={() => { setSupUrl(''); setSupKey(''); setSupOpen(true); }}>
              Set up cloud sync
            </button>
          ) : authEmail ? (
            <>
              <button
                className="c-btn"
                onClick={() => { void signOutNow().then(() => toast('Signed out — local data kept')); }}
              >Sign out</button>
              <button className="c-btn" onClick={() => { setSupUrl(''); setSupKey(''); setSupOpen(true); }}>
                Edit keys
              </button>
            </>
          ) : (
            <>
              <button className="c-btn p" onClick={() => navigate('/login')}>Sign in</button>
              <button className="c-btn" onClick={() => { setSupUrl(''); setSupKey(''); setSupOpen(true); }}>
                Edit keys
              </button>
            </>
          )}
        </div>
      </div>

      <Drawer open={supOpen} title="Cloud sync (Supabase)" onClose={() => setSupOpen(false)}>
        <div className="space-y-3">
          <div><label className="label">Project URL</label>
            <input className="input" value={supUrl} onChange={(e) => setSupUrl(e.target.value)} placeholder="https://xxxx.supabase.co" /></div>
          <div><label className="label">Anon key</label>
            <input className="input" value={supKey} onChange={(e) => setSupKey(e.target.value)} placeholder="eyJ…" /></div>
          <p className="text-[11px] text-muted">
            Or set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY before building. App runs fully offline without it.
          </p>
          <div className="flex gap-2 justify-end flex-wrap">
            {configured && (
              <button
                className="btn mr-auto"
                onClick={() => { clearSupabase(); void hydrate(); setSynced((v) => v + 1); toast('Supabase cleared'); }}
              >Clear keys</button>
            )}
            <button className="btn" onClick={() => setSupOpen(false)}>Cancel</button>
            <button
              className="btn btn-primary"
              onClick={() => {
                if (!supUrl.trim() || !supKey.trim()) { toast('Both fields required'); return; }
                saveSupabase(supUrl, supKey);
                setSupOpen(false);
                bumpSb(); // re-wires the auth listener + sync loop with the new keys
                toast('Keys saved — sign in to start syncing');
                navigate('/login');
              }}
            >Save</button>
          </div>
        </div>
      </Drawer>
    </div>
  );
}
