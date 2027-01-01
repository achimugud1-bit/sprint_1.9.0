import MemoryPanel from '../components/MemoryPanel';
import { ASSISTANT_NAME } from '../lib/assistant';
import { stopSpeaking } from '../lib/speech';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, FolderSymlink, MessageSquare, Sparkles, Zap, Palette } from 'lucide-react';
import { useStore } from '../store/useStore';
import { FOLDER_KEYS, ROOT_NAME, SHOPIFY_REFERRAL_LINK } from '../data/planConstants';
import { validateReferralLink } from '../lib/referral';
import { localIso } from '../lib/compute';
import { FOLDER_CHANGED, folderStatus, folderSupported, linkFolder, requestFolderPermission, setAutoFiling, unlinkFolder, type FolderStatus } from '../lib/folder';
import { autoFilePendingUploads } from '../lib/fileQueue';
import { AiKeySlots } from '../components/AiKeySlots';
import { AiUsagePanel } from '../components/AiUsagePanel';
import { hasGroqSlot, useAiSlots } from '../lib/aiSlots';
import { loadAiPrefs, saveAiPrefs } from '../lib/aiPrefs';
import { getInstallState, requestInstall, subscribeInstall } from '../lib/pwaInstall';

const installHint: Record<ReturnType<typeof getInstallState>, string> = {
  unavailable: 'Install is not available here. Check your browser menu for installation options.',
  ready: 'Install Sprint Command on this device for offline access.',
  prompting: 'Follow the browser’s installation prompt.',
  accepted: 'Installation accepted by your browser.',
  dismissed: 'Installation dismissed. Check your browser menu if you change your mind.',
  installed: 'The web app is installed.',
  failed: 'The install prompt could not open. Try your browser menu.',
};

export default function SettingsScreen() {
  const navigate = useNavigate();
  const settings = useStore((s) => s.settings);
  const patchSettings = useStore((s) => s.patchSettings);
  const toast = useStore((s) => s.toast);
  const [folder, setFolder] = useState<FolderStatus | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState('');

  useEffect(() => {
    let active = true;
    let refreshId = 0;
    const refresh = async () => {
      const current = ++refreshId;
      const next = await folderStatus();
      if (active && current === refreshId) setFolder(next);
    };
    void refresh();
    window.addEventListener(FOLDER_CHANGED, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener(FOLDER_CHANGED, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  const changeFolder = async (change: () => Promise<void>) => {
    setFolderBusy(true);
    setFolderError('');
    try { await change(); }
    catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') setFolderError(err instanceof Error ? err.message : String(err));
    } finally { setFolderBusy(false); }
  };
  const aiSlots = useAiSlots();
  const groqSaved = hasGroqSlot(aiSlots);
  const [aiPrefs, setAiPrefsState] = useState(() => loadAiPrefs());
  const [instructions, setInstructions] = useState(() => loadAiPrefs().customInstructions);
  const [theme, setTheme] = useState<string>(() => {
    try { return localStorage.getItem('sc.theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  });
  const applyTheme = (t: string) => {
    setTheme(t);
    try { localStorage.setItem('sc.theme', t); } catch { /* private mode */ }
    document.documentElement.dataset.theme = t;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#262624' : '#faf9f5');
  };

  const updateAiPrefs = (patch: Partial<typeof aiPrefs>) => {
    const next = { ...aiPrefs, ...patch };
    setAiPrefsState(next);
    saveAiPrefs(next);
  };
  const installState = useSyncExternalStore(subscribeInstall, getInstallState);

  return (
    <div className="flex flex-col gap-4 max-w-2xl">
      {/* header */}
      <div className="c-top">
        <div className="flex items-center gap-1.5 min-w-0">
          <button className="c-back" onClick={() => navigate('/more')} aria-label="Back to More">‹</button>
          <h1 className="font-display font-bold text-[22px] leading-tight">Settings</h1>
        </div>
      </div>
      <div className="card">
        <div className="mt-1">
          <Row label="Client Work Clearance" hint={settings.clearance ? 'ON — client tasks unlocked' : 'OFF — gated tasks show their fallback'}>
            <button
              onClick={() => void patchSettings({ clearance: !settings.clearance, clearanceDate: !settings.clearance ? localIso() : settings.clearanceDate })}
              className={`w-11 h-6 shrink-0 rounded-full border transition-colors relative ${settings.clearance ? 'bg-green-deep border-green' : 'bg-surface-2 border-line'}`}
              aria-pressed={settings.clearance}
            >
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-cream transition-all ${settings.clearance ? 'left-6' : 'left-1'}`} />
            </button>
          </Row>
          <DayOverrideRow />
          <Row label="Season-2 scenario" hint="A 2.5h · B 1.5h (default) · C 4h + study hour">
            <div className="flex gap-1.5">
              {(['A', 'B', 'C'] as const).map((s) => (
                <button key={s}
                  className={`w-9 h-9 rounded-lg border font-mono text-sm ${settings.scenario === s ? 'border-green text-green bg-green/10' : 'border-line text-muted'}`}
                  onClick={() => void patchSettings({ scenario: s })}>{s}</button>
              ))}
            </div>
          </Row>
          <Row label="Soft tick sound" hint="plays when a box is ticked">
            <button
              onClick={() => void patchSettings({ muted: !settings.muted })}
              className={`w-11 h-6 shrink-0 rounded-full border transition-colors relative ${!settings.muted ? 'bg-green-deep border-green' : 'bg-surface-2 border-line'}`}
              aria-pressed={!settings.muted}
            >
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-cream transition-all ${!settings.muted ? 'left-6' : 'left-1'}`} />
            </button>
          </Row>
        </div>
      </div>

      {/* folder structure */}
      <div className="card">
        <div className="flex items-center gap-2 mb-3">
          <FolderSymlink size={16} className="text-amber" />
          <h2 className="font-display font-bold text-[15px]">Folder structure</h2>
        </div>
        <div className="flex flex-col">
          {FOLDER_KEYS.map((f) => (
            <div key={f} className="flex items-center gap-3 py-2.5 border-b border-dashed border-line last:border-0">
              <span className="w-24 shrink-0 font-mono text-xs text-muted">{f}</span>
              <span className="font-mono text-xs min-w-0 break-all">{ROOT_NAME}/{f}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted mt-2">Folder names are fixed to the guide paths so evidence always files to the same place. Files already saved are never moved.</p>
        <div className="flex gap-2 mt-3.5 flex-wrap">
          <button className="btn" onClick={() => void changeFolder(async () => {
            const name = await linkFolder(settings.folderMap);
            toast(`Linked: ${name}`);
          })} disabled={!folderSupported() || folderBusy}>{folder?.name ? 'Change folder' : 'Link folder'}</button>
          {folder?.name && <button className="btn" disabled={folderBusy} onClick={() => void changeFolder(async () => {
            await unlinkFolder(); toast('Folder unlinked');
          })}>Unlink</button>}
          {folder?.name && (folder.permission === 'prompt' || folder.permission === 'denied') && (
            <button className="btn" disabled={folderBusy} onClick={() => void changeFolder(async () => {
              if (!await requestFolderPermission()) throw new Error('Write access was not granted. Try linking the folder again.');
            })}>Restore write access</button>
          )}
        </div>
        <p className="text-xs text-muted mt-2.5">
          {folder?.name ? <><span className="font-mono">{folder.name}</span> · {folder.permission === 'granted' ? 'write access granted' : 'write access not verified'}</>
            : !folder ? 'Checking local folder…' : !folderSupported() ? 'Folder linking is unavailable in this browser. Download copies from Evidence.' : 'No folder linked on this device.'}
        </p>
        {folder?.name && (
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            <button className="btn" aria-pressed={folder.autoFile} disabled={folderBusy || (!folder.autoFile && folder.permission !== 'granted')}
              onClick={() => void changeFolder(async () => {
                await setAutoFiling(!folder.autoFile);
                toast(folder.autoFile ? 'Automatic filing off' : 'Automatic filing on for this folder');
                if (!folder.autoFile) {
                  const res = await autoFilePendingUploads(settings.folderMap);
                  if (res?.errors.length) setFolderError(`${res.errors.length} could not be filed. Check Evidence for details.`);
                }
              })}>{folder.autoFile ? 'Automatic filing: on' : 'Automatic filing: off'}</button>
            <span className="text-xs text-muted">When enabled, pending evidence is filed after sync while this folder has write access.</span>
          </div>
        )}
        {folderError && <p className="text-xs text-amber mt-2" role="alert">{folderError}</p>}
        <p className="text-[11px] text-muted mt-2.5 font-mono break-all">&lt;linked folder&gt;/&lt;subfolder&gt;/{'{YYYY-MM-DD}_dNN_slug.ext'}</p>
      </div>

      <ReferralLinkCard />

      <div className="card flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-[200px]">
          <div className="font-semibold text-sm flex items-center gap-1.5"><Zap size={14} className="text-green" /> Install app</div>
          <div className="text-xs text-muted" role="status">{installHint[installState]}</div>
        </div>
        <button className="btn btn-primary" disabled={installState !== 'ready'} onClick={() => void requestInstall()}>Install</button>
      </div>

      {/* Appearance */}
      <div className="card">
        <div className="flex items-center gap-1.5 mb-1">
          <Palette size={14} className="text-green" /> Appearance
        </div>
        <div className="text-xs text-muted mb-3">Claude's palette — cream light or near-black dark.</div>
        <div className="c-seg" role="tablist" aria-label="Theme">
          {(['light', 'dark'] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={theme === t}
              className={theme === t ? 'on' : ''}
              onClick={() => applyTheme(t)}
            >
              {t === 'light' ? 'Claude light' : 'Claude dark'}
            </button>
          ))}
        </div>
      </div>

      {/* Groq AI */}
      <div className="card">
        <div className="flex items-center gap-1.5 mb-1">
          <Sparkles size={16} className="text-green" />
          <h2 className="font-display font-bold text-[15px]">Groq AI</h2>
          <span className={`pill ml-auto ${groqSaved ? 'green' : ''}`}>{groqSaved ? 'key saved' : 'no key'}</span>
        </div>
        <div className="text-xs text-muted leading-relaxed">
          Powers {ASSISTANT_NAME} (GPT-OSS 120B for chat, Qwen 3.8 for images) and automatic guide arrangement. Keys are saved
          encrypted on the server for your signed-in account, are never shown again in full, and are used only by the server to
          call Groq. Each slot holds one key. Extra slots do not raise provider limits. Groq receives the chat text, attached files and images, hosted-browser screenshots, and any built-in web searches Thiã makes.
          Free key: console.groq.com/keys (use a GROQ key, never a Supabase secret).
        </div>
        <AiKeySlots />
        <AiUsagePanel />
      </div>

      {/* AI control */}
      <div className="card">
        <div className="flex items-center gap-1.5 mb-1">
          <Bot size={16} className="text-green" />
          <h2 className="font-display font-bold text-[15px]">AI control</h2>
          <span className={`pill ml-auto ${aiPrefs.controlEnabled ? 'green' : ''}`}>
            {aiPrefs.controlEnabled ? 'ON' : 'OFF'}
          </span>
        </div>
        <div className="text-xs text-muted leading-relaxed">
          When ON, the assistant can change this app for you: mark tasks done or reopen them, log outreach and add Money jobs, edit or delete Log and Money entries, file your attached photos into Evidence slots, save Guides (for one task, or a whole day), delete a Guide (one task or a whole day, not while cloud sync is signed in), save Sunday rituals, open another day, change the scenario or tick sound, and flip clearance. Changes that delete records, change amounts or fees, or replace a whole day’s guide show a review card first. Every action shows a ✓ chip in the chat. Turn it off to make the AI answer-only.
        </div>
        <button
          onClick={() => updateAiPrefs({ controlEnabled: !aiPrefs.controlEnabled })}
          className={`w-11 h-6 mt-2.5 shrink-0 rounded-full border transition-colors relative ${aiPrefs.controlEnabled ? 'bg-green-deep border-green' : 'bg-surface-2 border-line'}`}
          aria-pressed={aiPrefs.controlEnabled}
        >
          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-cream transition-all ${aiPrefs.controlEnabled ? 'left-6' : 'left-1'}`} />
        </button>
      </div>

      {/* Custom instructions + read-aloud */}
      <div className="card">
        <div className="flex items-center gap-1.5 mb-1">
          <MessageSquare size={16} className="text-amber" />
          <h2 className="font-display font-bold text-[15px]">Custom instructions</h2>
        </div>
        <div className="text-xs text-muted leading-relaxed mb-2">
          Standing style/rules for every reply — e.g. “always answer in 3 bullets”, “use Nigerian
          English”, “never exceed 100 words”.
        </div>
        <textarea
          className="input text-[13px]"
          rows={3}
          placeholder="How should the AI always behave?"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
        <div className="flex gap-2 mt-2 flex-wrap items-center">
          <button
            className="btn btn-primary"
            onClick={() => { updateAiPrefs({ customInstructions: instructions }); toast('Instructions saved'); }}
          >Save</button>
          <button
            className={`btn ${aiPrefs.readAloud ? 'btn-primary' : ''}`}
            onClick={() => { updateAiPrefs({ readAloud: !aiPrefs.readAloud }); if (aiPrefs.readAloud) void stopSpeaking(); toast(aiPrefs.readAloud ? 'Read-aloud off' : 'Read-aloud on'); }}
          >
            {aiPrefs.readAloud ? 'Read aloud: on' : 'Read aloud: off'}
          </button>
        </div>
      </div>

      <MemoryPanel
        enabled={aiPrefs.memoryEnabled}
        onToggle={() => { updateAiPrefs({ memoryEnabled: !aiPrefs.memoryEnabled }); toast(aiPrefs.memoryEnabled ? 'Memory off' : 'Memory on'); }}
        toast={(text) => toast(text)}
      />

      <div className="card text-xs text-muted font-mono leading-relaxed">
        Sprint Command {__APP_VERSION__} · 84 days · 2026-12-21 → 2027-03-14<br />
        offline-first · single-user · last-write-wins sync<br />
        Data: AI requests go to Groq. Saved memory is kept on this device, separately for each signed-in account, and only the memory relevant to a request is sent to Groq with it. Web research, when you are signed in, sends search queries and the addresses of pages it reads
        to Tavily, a search provider, through the browser service. Hosted browser sessions run on Hyperbrowser through the browser service. When you are signed in,
        tasks, money, outreach, guides, settings, evidence files, and AI chat messages (including extracted text from attached documents;
        images are removed) sync to the app’s Supabase backend.
      </div>
    </div>
  );
}

/**
 * Shopify Partner referral link, pasted from the Shopify Partner dashboard. Saved on this
 * device only. A failed save says so and keeps the previous link.
 */
function ReferralLinkCard() {
  const saved = useStore((s) => s.settings.referralLink);
  const patchSettings = useStore((s) => s.patchSettings);
  const toast = useStore((s) => s.toast);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isPlaceholder = saved === SHOPIFY_REFERRAL_LINK;

  const save = async () => {
    let value: string;
    try {
      value = validateReferralLink(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check the link and try again.');
      return;
    }
    setBusy(true);
    try {
      await patchSettings({ referralLink: value });
      setError('');
      toast('Referral link saved on this device.');
    } catch {
      setError('Could not save the referral link. The previous link is still in place.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="flex items-center gap-2 mb-2">
        <h2 className="font-display font-bold text-[15px]">Shopify referral link</h2>
      </div>
      <p className="text-xs text-muted mb-2.5">
        {isPlaceholder
          ? 'Still the placeholder. Paste your link from the Shopify Partner dashboard.'
          : 'Saved on this device. Not synced to other devices.'}
      </p>
      <label className="block text-xs text-muted mb-1" htmlFor="referral-link">Your referral link</label>
      <input
        id="referral-link"
        className="input !py-1.5 font-mono text-xs w-full"
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder="https://shopify.pxf.io/…"
        value={draft}
        onChange={(e) => { setDraft(e.target.value); setError(''); }}
      />
      {error && <p className="text-xs text-amber mt-2" role="alert">{error}</p>}
      <div className="flex gap-2 mt-3">
        <button className="btn btn-primary" disabled={busy || draft.trim() === saved} onClick={() => void save()}>Save link</button>
      </div>
    </div>
  );
}

/**
 * Device-local "treat this plan day as today". Plan dates are not changed and
 * the override is not synced. Invalid or failed saves are reported, never shown as done.
 */
function DayOverrideRow() {
  const override = useStore((s) => s.settings.dayOverride);
  const patchSettings = useStore((s) => s.patchSettings);
  const toast = useStore((s) => s.toast);
  const [draft, setDraft] = useState(override ? String(override) : '');
  const [busy, setBusy] = useState(false);

  const save = async (value: number | null) => {
    setBusy(true);
    try {
      await patchSettings({ dayOverride: value });
      toast(value ? `Dashboard now shows Day ${value}.` : 'Day override off: using today\'s date.');
    } catch {
      toast('Could not save the day override. Nothing changed.');
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    const n = Number(draft.trim());
    if (!Number.isInteger(n) || n < 1 || n > 84) {
      toast('Enter a whole day number from 1 to 84.');
      return;
    }
    void save(n);
  };

  return (
    <Row label="Current day override" hint={override ? `Showing Day ${override} as today. Plan dates are unchanged.` : 'Off — the app uses today\'s real date.'}>
      <div className="flex items-center gap-1.5">
        <input
          className="input !py-1.5 font-mono text-xs w-16"
          type="number" min={1} max={84} inputMode="numeric"
          aria-label="Day number to treat as today"
          placeholder="1–84"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button className="btn" disabled={busy} onClick={apply}>Set</button>
        <button className="btn" disabled={busy || !override} onClick={() => { setDraft(''); void save(null); }}>Clear</button>
      </div>
    </Row>
  );
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-info">
        <div className="text-sm font-semibold">{label}</div>
        <div className="text-xs text-muted">{hint}</div>
      </div>
      {children}
    </div>
  );
}
