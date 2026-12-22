import { ASSISTANT_NAME } from './lib/assistant';
import { FolderOpen, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HashRouter, NavLink, Route, Routes } from 'react-router-dom';
import { Flame, Images, Settings as Cog, Volume2, VolumeX } from 'lucide-react';
import { useStore } from './store/useStore';
import { startSyncLoop, enqueueMissingLocal, flushOutbox, pullRemote } from './lib/sync';
import { isDocFile, extractDocText } from './lib/docText';
import { saveEvidence } from './lib/fileQueue';
import { tasksForScenario } from './lib/compute';
import { newId } from './lib/db';
import { onAuthChange } from './lib/supabase';
import { db } from './lib/db';
import { sumReceivedNet } from './lib/fees';
import { DAYS, dayByN } from './data/days';
import { TARGET_STRETCH, TARGET_SUCCESS } from './data/planConstants';
import FlameLogo from './components/FlameLogo';
import { autoBackup } from './lib/backup';
import ToastHost from './components/Toast';
import DayView from './screens/DayView';
import OutreachLog from './screens/OutreachLog';
import MoneyLog from './screens/MoneyLog';
import Coach from './screens/Coach';
import More from './screens/More';
import Login from './screens/Login';
import Guide from './screens/Guide';
import AiChat from './screens/AiChat';
import Ritual from './screens/Ritual';
import EvidenceScreen from './screens/Evidence';
import SettingsScreen from './screens/Settings';

/* ── the preview's five icons (22px, 1.8 stroke) ─────── */
const svgProps = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
};
const IconToday = (p: { className?: string }) => (
  <svg {...svgProps} className={p.className} aria-hidden><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M8 3v4M16 3v4M3 10h18M9 15l2 2 4-4" /></svg>
);
const IconLog = (p: { className?: string }) => (
  <svg {...svgProps} className={p.className} aria-hidden><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
);
const IconMoney = (p: { className?: string }) => (
  <svg {...svgProps} className={p.className} aria-hidden>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v10M9.5 9.8c0-1 1-1.7 2.5-1.7s2.5.7 2.5 1.8-1 1.5-2.5 1.9-2.5.8-2.5 1.9 1 1.8 2.5 1.8 2.5-.7 2.5-1.7" />
  </svg>
);
const IconCoach = (p: { className?: string }) => (
  <svg {...svgProps} className={p.className} aria-hidden>
    <path d="M12 3c1 3.5 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.2 2-4 0 2 1 3 2 3 0-3-1-6 1-9z" />
  </svg>
);
const IconMore = (p: { className?: string }) => (
  <svg {...svgProps} className={p.className} aria-hidden>
    <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
  </svg>
);

type IconCmp = (p: { className?: string }) => JSX.Element;

const IconThia: IconCmp = ({ className }) => <Sparkles className={className} />;

const NAV_MAIN: { to: string; label: string; Icon: IconCmp; end?: boolean }[] = [
  { to: '/', label: 'Today', Icon: IconToday, end: true },
  { to: '/log', label: 'Log', Icon: IconLog },
  { to: '/money', label: 'Money', Icon: IconMoney },
  { to: '/ai', label: ASSISTANT_NAME, Icon: IconThia },
  { to: '/coach', label: 'Coach', Icon: IconCoach },
  { to: '/more', label: 'More', Icon: IconMore },
];

const NAV_SUB = [
  { to: '/ritual', label: 'Sunday ritual', icon: Flame },
  { to: '/evidence', label: 'Evidence', icon: Images },
  { to: '/settings', label: 'Settings', icon: Cog },
];

const railClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors border ${
    isActive
      ? 'bg-surface border-green/35 text-green'
      : 'bg-transparent border-transparent text-muted hover:bg-surface hover:text-cream'
  }`;

const subClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2.5 pl-4 pr-3 py-2 rounded-xl text-[13px] transition-colors ${
    isActive ? 'text-green bg-surface' : 'text-muted hover:text-cream hover:bg-surface'
  }`;

const tabClass = ({ isActive }: { isActive: boolean }) =>
  `flex-1 min-w-0 flex flex-col items-center gap-[3px] py-1.5 rounded-xl text-[11px] transition-colors ${
    isActive ? 'text-green bg-green/10' : 'text-muted'
  }`;

export default function App() {
  // AI route runs full-bleed (Claude-style, no padded card frame)
  const [hashRoute, setHashRoute] = useState(() => window.location.hash || '#/');
  useEffect(() => {
    const onHash = () => setHashRoute(window.location.hash || '#/');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const hydrate = useStore((s) => s.hydrate);
  const hydrated = useStore((s) => s.hydrated);
  const money = useStore((s) => s.money);
  const muted = useStore((s) => s.settings.muted);
  const clearance = useStore((s) => s.settings.clearance);
  const patchSettings = useStore((s) => s.patchSettings);
  const selectedDay = useStore((s) => s.selectedDay);
  const sbNonce = useStore((s) => s.sbNonce);
  const [ready, setReady] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [kbOpen, setKbOpen] = useState(false); // typing → bottom tabs hide (Claude behavior)

  // AI route: lock page scroll so ONLY the message list scrolls (header + composer never move)
  useEffect(() => {
    document.documentElement.classList.toggle('ai-route', hashRoute.startsWith('#/ai'));
    return () => document.documentElement.classList.remove('ai-route');
  }, [hashRoute]);
  const dropDepth = useRef(0);

  // Hide the bottom tab bar whenever a text field has focus or the on-screen
  // keyboard opens — the keyboard owns the bottom of the screen, not the nav.
  useEffect(() => {
    const isField = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);
    };
    const onFocusIn = (e: FocusEvent) => { if (isField(e.target)) setKbOpen(true); };
    const onFocusOut = (e: FocusEvent) => { if (!isField(e.relatedTarget)) setKbOpen(false); };
    const vv = window.visualViewport;
    const onVV = () => {
      if (!vv) return;
      const keyboard = window.innerHeight - vv.height > 140;
      setKbOpen((k) => k || keyboard ? (keyboard || isField(document.activeElement)) : false);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    vv?.addEventListener('resize', onVV);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      vv?.removeEventListener('resize', onVV);
    };
  }, []);

  // ── drag & drop: images → Ask AI, other files → Evidence queue ──
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dropDepth.current += 1;
      setDropActive(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onLeave = () => {
      dropDepth.current = Math.max(0, dropDepth.current - 1);
      if (dropDepth.current === 0) setDropActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dropDepth.current = 0;
      setDropActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      void handleDroppedFiles(files);
    };

    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDroppedFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    const others = files.filter((f) => !f.type.startsWith('image/'));
    const st = useStore.getState();

    if (images.length) {
      const urls: string[] = [];
      for (const f of images.slice(0, 3)) {
        urls.push(await new Promise<string>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => resolve('');
          r.readAsDataURL(f);
        }));
      }
      const clean = urls.filter(Boolean);
      if (clean.length) {
        st.addPendingImages(clean);
        window.location.hash = '#/ai'; // App sits outside the Router — navigate via the hash
        st.toast(`${clean.length} image${clean.length > 1 ? 's' : ''} → ${ASSISTANT_NAME}`);
      }
    }

    // wave 2: documents (PDF/CSV/…) go to Ask AI as text attachments
    const docFiles = others.filter((f) => isDocFile(f));
    const evidenceFiles = others.filter((f) => !isDocFile(f));
    if (docFiles.length) {
      try {
        const extracted: { name: string; text: string }[] = [];
        for (const f of docFiles.slice(0, 4)) {
          extracted.push({ name: f.name, text: await extractDocText(f) });
        }
        st.addPendingDocs(extracted);
        window.location.hash = '#/ai';
        st.toast(`${extracted.length} file${extracted.length > 1 ? 's' : ''} → ${ASSISTANT_NAME}`);
      } catch (err) {
        st.toast(`Could not read ${docFiles[0]?.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (evidenceFiles.length) {
      for (const file of evidenceFiles) {
        try {
          const s2 = useStore.getState();
          const day = dayByN(s2.selectedDay);
          const tasks = tasksForScenario(day, s2.settings.scenario);
          const have = new Set(s2.evidence.map((ev) => ev.id));
          let ctx: Parameters<typeof saveEvidence>[0] | null = null;
          outer: for (const t of tasks) {
            for (const slot of t.evidence ?? []) {
              if (!have.has(slot.id)) {
                ctx = {
                  dayN: day.n, date: day.date, taskId: t.id, slotId: slot.id,
                  folder: slot.folder, slug: slot.slug, accept: slot.accept,
                  folderMap: s2.settings.folderMap, rootName: s2.settings.rootName,
                };
                break outer;
              }
            }
          }
          if (!ctx) {
            const slug = (file.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)) || 'dropped-file';
            const ext = (file.name.match(/\.(\w+)$/)?.[1] ?? 'bin').toLowerCase();
            ctx = {
              dayN: day.n, date: day.date, taskId: tasks[0]?.id ?? `d${day.n}-misc`,
              slotId: newId(), folder: '01-admin', slug, accept: `.${ext}`,
              folderMap: s2.settings.folderMap, rootName: s2.settings.rootName,
            };
          }
          await saveEvidence(ctx, file);
          await s2.hydrate();
          st.toast(`Queued ${file.name} → Evidence (Day ${day.n})`);
        } catch (err) {
          st.toast(`Could not queue ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  };

  useEffect(() => {
    let stop: (() => void) | undefined;
    let unsubAuth: (() => void) | undefined;
    void hydrate().then(() => {
      setReady(true);
      stop = startSyncLoop(() => void useStore.getState().hydrate());
      // sync runs only while a session exists; react to sign-in/out from anywhere
      unsubAuth = onAuthChange(async (email, uid) => {
        useStore.getState().setAuth(email);
        if (!uid) return;
        const prev = localStorage.getItem('sc.supabase.uid');
        if (prev && prev !== uid) {
          // different account on this device → start clean so rows never cross accounts
          for (const t of ['taskCompletion', 'touches', 'money', 'rituals', 'evidence', 'guides', 'outbox', 'kv', 'blobs']) {
            await db.table(t).clear();
          }
          // AI chats live in localStorage — never carry them across accounts
          localStorage.removeItem('sc.ai.chats.v2');
          localStorage.removeItem('sc.ai.messages');
          useStore.getState().toast('Signed into a different account — local data reset to match it');
        }
        localStorage.setItem('sc.supabase.uid', uid);
        await useStore.getState().hydrate();
        await enqueueMissingLocal(); // queue anything made before the cloud existed
        await flushOutbox(); // push anything made while signed out
        await pullRemote();  // then take the account's data from other devices
        await useStore.getState().hydrate();
      });
    });
    return () => { stop?.(); unsubAuth?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sbNonce]);

  // save today's backup once the data is loaded, and again when the app is put away
  useEffect(() => {
    if (!ready) return undefined;
    void autoBackup();
    const onHide = () => { if (document.hidden) void autoBackup(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [ready]);

  if (!ready || !hydrated) {
    return (
      <div className="min-h-screen grid place-items-center text-muted font-mono text-sm">
        <span className="flame-flicker">Sprint Command…</span>
      </div>
    );
  }

  const received = sumReceivedNet(money);
  const elapsed = Math.round((selectedDay / DAYS.length) * 100);
  const week = DAYS[selectedDay - 1].week;

  return (
    <HashRouter>
      <div className="min-h-screen">
        {/* ── desktop top strip (phone uses per-screen headers, per preview) ── */}
        <header className="hidden lg:flex sticky top-0 z-40 border-b border-line bg-ink/95 backdrop-blur">
          <div className="mx-auto w-full max-w-[1080px] px-6 h-14 items-center gap-3 flex">
            <FlameLogo className="w-6 h-6 flame-flicker shrink-0" />
            <div className="shrink-0 mr-1">
              <div className="font-display font-bold text-[15px] leading-none">Sprint Command</div>
              <div className="font-mono text-[9px] text-muted tracking-[0.08em]">84-DAY CONSOLE</div>
            </div>

            <div className="flex items-center gap-2 flex-1 max-w-[220px]" title={`Day ${selectedDay} of 84`}>
              <div className="relative h-1.5 flex-1 rounded-full bg-line overflow-hidden">
                <div className="h-full rounded-full bg-gradient-to-r from-green-deep via-green to-amber transition-all" style={{ width: `${elapsed}%` }} />
              </div>
              <span className="font-mono text-[11px] text-muted whitespace-nowrap">Day {selectedDay}/84</span>
            </div>

            <div className="flex-1" />

            <div className="flex items-center gap-3 rounded-full border border-line bg-surface px-3 py-1.5 font-mono text-[11px]">
              <span className="whitespace-nowrap">recv <b className="text-green font-semibold">${received}/${TARGET_SUCCESS}</b></span>
              <span className="w-px h-3.5 bg-line" />
              <span className="whitespace-nowrap">stretch <b className="text-amber font-semibold">${received}/${TARGET_STRETCH}</b></span>
            </div>
            <span className="chip">Week {week}</span>
            <button
              className="btn !px-2 !py-1.5"
              title={muted ? 'Unmute ticks' : 'Mute ticks'}
              onClick={() => void patchSettings({ muted: !muted })}
            >
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
          </div>
        </header>

        <div className="flex items-start">
          {/* ── side rail (desktop) ───────────────────── */}
          <nav className="hidden lg:flex flex-col gap-1 w-52 shrink-0 border-r border-line px-3 py-4 sticky top-14 max-h-[calc(100vh-3.5rem)] overflow-y-auto self-start">
            {NAV_MAIN.map(({ to, label, Icon, end }) => (
              <NavLink key={to} to={to} end={end} className={railClass}>
                <Icon className="w-[17px] h-[17px] shrink-0" /> <span className="truncate">{label}</span>
              </NavLink>
            ))}

            <div className="mt-3 mb-1 px-3 font-mono text-[10px] uppercase tracking-[0.1em] text-muted/70">inside More</div>
            {NAV_SUB.map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} className={subClass}>
                <Icon size={14} className="shrink-0" /> <span className="truncate">{label}</span>
              </NavLink>
            ))}

            <div className="mt-auto flex flex-col gap-2 pt-5 px-1">
              <div className={`flex items-center gap-2 font-mono text-[11px] border rounded-lg bg-surface px-2.5 py-2 ${
                clearance ? 'text-green border-green/40' : 'text-muted border-line'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${clearance ? 'bg-green' : 'bg-danger'}`} />
                Clearance {clearance ? 'ON' : 'OFF'}
              </div>
              <div className="flex items-center gap-2 font-mono text-[11px] text-green border border-green/40 rounded-lg bg-surface px-2.5 py-2">
                <span className="w-1.5 h-1.5 rounded-full bg-green shrink-0" /> Offline-ready
              </div>
            </div>
          </nav>

          {/* ── main ─────────────────────────────────── */}
          <main className={`flex-1 min-w-0 w-full ${hashRoute.startsWith('#/ai')
            ? `main-bleed${kbOpen ? ' kb-open' : ''}`
            : 'max-w-[720px] mx-auto px-4 py-4 pb-32 lg:pb-12'}`}>
            <Routes>
              <Route path="/" element={<DayView />} />
              <Route path="/log" element={<OutreachLog />} />
              <Route path="/money" element={<MoneyLog />} />
              <Route path="/coach" element={<Coach />} />
              <Route path="/guide" element={<Guide />} />
              <Route path="/ai" element={<AiChat />} />
              <Route path="/more" element={<More />} />
              <Route path="/login" element={<Login />} />
              <Route path="/ritual" element={<Ritual />} />
              <Route path="/evidence" element={<EvidenceScreen />} />
              <Route path="/settings" element={<SettingsScreen />} />
            </Routes>
          </main>
        </div>

        {/* ── bottom tabs (phone) — hidden while typing so the keyboard owns the bottom (Claude behavior) ── */}
        <nav className={`lg:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-6 gap-1 border-t border-line bg-surface px-1.5 pt-2 pb-[max(14px,env(safe-area-inset-bottom))] ${kbOpen ? 'hidden' : ''}`}>
          {NAV_MAIN.map(({ to, label, Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={tabClass}>
              <Icon className="w-[22px] h-[22px]" />
              <span className="truncate w-full text-center">{label}</span>
            </NavLink>
          ))}
        </nav>

        <ToastHost />
        {dropActive && (
          <div className="c-dropzone" aria-hidden>
            <div className="c-dropzone-card">
              <FolderOpen size={26} />
              <b>Drop it</b>
              <small>Images open {ASSISTANT_NAME} · other files queue to Evidence</small>
            </div>
          </div>
        )}
      </div>
    </HashRouter>
  );
}
