import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronLeft, Copy, Globe, ImagePlus, List, Mic, MicOff, Paperclip, Pencil, Pin, PinOff, Plus, RefreshCw, Square, Trash2, Volume2, VolumeX, X, Bot, FileText } from 'lucide-react';
import { useStore } from '../store/useStore';
import { buildSystemPrompt } from '../lib/aiPrompt';
import {
  BROWSER_SEARCH_TOOL, GROQ_MODEL, GROQ_VISION_MODEL, groqChat, groqStream,
  type ChatMsg, type ContentPart, type ToolDef,
} from '../lib/groq';
import { CLASSIFIER_PROMPT } from '../lib/aiPrompt';
import { parseApproval, parseMode, type ChatMode } from '../lib/artifacts';
import { addPlan, newPlanId, loadPlans, takePlan, type PendingPlan } from '../lib/plans';
import { speak, stopSpeaking } from '../lib/speech';
import { APP_TOOLS, READ_TOOLS, executeTool } from '../lib/aiTools';
import { loadAiPrefs, saveAiPrefs, type AiPrefs } from '../lib/aiPrefs';
import {
  activeChat, deriveTitle, filterChats, loadAiStore, msgId, newChat,
  onAiChatsChanged, saveAiStore, sortChats, type AiMsg, type AiStore,
} from '../lib/aiChat';
import { pushChat, pushChatDelete } from '../lib/aiSync';
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { extractDocText, isDocFile } from '../lib/docText';
import ArtifactView, { ArtifactCards } from '../components/ArtifactView';
import type { Artifact } from '../lib/artifacts';
import FlameLogo from '../components/FlameLogo';
import RenderMd from '../components/RenderMd';
import StreamingReply from '../components/StreamingReply';
import { ASSISTANT_NAME } from '../lib/assistant';
import Drawer from '../components/Drawer';

const MAX_ATTS = 3;

/** High-risk plans go through this instead of direct execution (hybrid). */
const PROPOSE_ACTION_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'propose_action',
    description:
      'Propose a HIGH-RISK action plan for the user to approve. Do not execute anything yourself.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One-line summary of the change' },
        steps: {
          type: 'array',
          items: { type: 'string' },
          description: 'At most 5 numbered steps: screen, item, old value → new value',
        },
      },
      required: ['summary', 'steps'],
    },
  },
};

const SUGGESTIONS = [
  "Explain today's tasks one by one",
  'What is due or locked right now?',
  'Draft my Fiverr opener message',
  'File this photo to the right slot',
];

/** Downscale images for Groq (20 MB / token limits). */
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(String(reader.result));
      img.onload = () => {
        const max = 1568;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        if (scale === 1 && file.size < 900_000) { resolve(String(reader.result)); return; }
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function toApi(msgs: AiMsg[]): ChatMsg[] {
  return msgs.map((m) => {
    const docBlock = m.docs?.length
      ? '\n\n' + m.docs.map((d) => `---\nAttached file: ${d.name}\n${d.text}`).join('\n\n')
      : '';
    if (!m.images || m.images.length === 0) return { role: m.role, content: m.text + docBlock };
    const parts: ContentPart[] = [
      { type: 'text', text: (m.text || 'Please analyse this image.') + docBlock },
    ];
    for (const url of m.images) parts.push({ type: 'image_url', image_url: { url } });
    return { role: m.role, content: parts };
  });
}

function hhmm(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Ask AI — streaming chat page with app-control tools, multi-chat, voice. */
export default function AiChat() {
  const navigate = useNavigate();
  const toast = useStore((s) => s.toast);
  const pendingImages = useStore((s) => s.pendingImages);
  const clearPendingImages = useStore((s) => s.clearPendingImages);
  const pendingDocs = useStore((s) => s.pendingDocs);
  const clearPendingDocs = useStore((s) => s.clearPendingDocs);
  const selectedDay = useStore((s) => s.selectedDay);

  const [store, setStore] = useState<AiStore>(() => loadAiStore());
  const [input, setInput] = useState('');
  const [atts, setAtts] = useState<string[]>([]);
  const [docs, setDocs] = useState<{ name: string; text: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState<string | null>(null);
  const [status, setStatus] = useState('Thinking');
  const shownRef = useRef(0);
  const [listOpen, setListOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<AiPrefs>(() => loadAiPrefs());
  const [atBottom, setAtBottom] = useState(true);
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [listening, setListening] = useState(false);
  const inputRef = useRef('');

  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const atBottomRef = useRef(true);
  const recRef = useRef<{ start(): void; stop(): void } | null>(null);
  const lastSpokenRef = useRef<string>('');

  const chat = activeChat(store);
  const hasKey = Boolean(localStorage.getItem('sc.groq.key'));
  const showVision = atts.length > 0;

  // Latest store, readable synchronously inside async flows. Without this,
  // two patches in the same tick both start from the old state and the second
  // one silently drops the first (bug: user questions vanished from chats).
  const storeRef = useRef(store);
  storeRef.current = store;

  const persist = (next: AiStore) => {
    storeRef.current = next; // chain synchronously for follow-up patches
    setStore(next);
    saveAiStore(next);
    // wave 2: mirror the active chat to Supabase (no-op when not configured)
    const c = next.chats.find((x) => x.id === next.activeId);
    if (c) void pushChat(c);
  };

  const patchChat = (id: string, fn: (c: typeof chat) => typeof chat) => {
    const prev = storeRef.current;
    const next: AiStore = {
      ...prev,
      chats: sortChats(prev.chats.map((c) => (c.id === id ? fn(c) : c))),
    };
    persist(next);
    return next;
  };

  useEffect(() => { inputRef.current = input; }, [input]);

  // dropped files from anywhere in the app arrive here
  useEffect(() => {
    if (pendingImages.length) {
      setAtts((a) => [...a, ...pendingImages].slice(0, MAX_ATTS));
      clearPendingImages();
    }
  }, [pendingImages, clearPendingImages]);

  useEffect(() => {
    if (pendingDocs.length) {
      setDocs((d) => [...d, ...pendingDocs].slice(0, 4));
      clearPendingDocs();
    }
  }, [pendingDocs, clearPendingDocs]);

  // wave 2: a remote pull updated chats on another device — re-read storage
  useEffect(() => onAiChatsChanged(() => { setStore(loadAiStore()); }), []);

  const scrollToEnd = (smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => { scrollToEnd(); }, [chat.id]);

  // auto-follow the stream only when the user is already at the bottom
  useEffect(() => {
    if (streamText !== null && atBottomRef.current) scrollToEnd();
  }, [streamText]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
  };

  const grow = () => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  };

  const setPrefs = (p: AiPrefs) => {
    setPrefsState(p);
    saveAiPrefs(p);
  };

  // ── send (streaming + tool loop) ───────────────────────────────
  const send = async (opts?: { reuse?: boolean; text?: string }) => {
    if (busy) return;
    if (listening || micDesiredRef.current) void stopMic(false);
    void stopSpeaking();
    if (!localStorage.getItem('sc.groq.key')) {
      toast('Add your Groq key first: Settings → Groq AI');
      return;
    }

    let history: AiMsg[];
    let lastUser: AiMsg | null = null;
    let mode: ChatMode = 'answer';
    let approvedPlan: PendingPlan | null = null;

    if (opts?.reuse) {
      const msgs = chat.messages;
      lastUser = msgs.length && msgs[msgs.length - 1].role === 'user' ? msgs[msgs.length - 1] : null;
      if (!lastUser) return;
      history = msgs;
    } else {
      const text = (opts?.text ?? input).trim();
      if (!text && atts.length === 0) return;
      lastUser = {
        id: msgId(),
        role: 'user',
        text,
        images: atts.length ? [...atts] : undefined,
        docs: docs.length ? docs : undefined,
        ts: Date.now(),
      };
      history = [...chat.messages, lastUser];
      const title = chat.title === 'New chat' ? deriveTitle(text || docs[0]?.name || 'Image') : chat.title;
      patchChat(chat.id, (c) => ({ ...c, title, messages: history, updatedAt: Date.now() }));
      setInput('');
      setAtts([]);
      setDocs([]);
      if (taRef.current) taRef.current.style.height = 'auto';
    }

    setBusy(true);
    setStreamText('');

    // ── step 1: classify the message (two-call flow, user-approved spec) ──
    const approval = parseApproval(lastUser.text);
    if (approval.approved) {
      approvedPlan = approval.planId ? takePlan(approval.planId) : null;
      mode = 'action';
    } else if (lastUser.images?.length) {
      mode = 'answer'; // images skip classification (vision path)
    } else {
      try {
        const raw = await groqChat(
          [
            { role: 'system', content: CLASSIFIER_PROMPT },
            { role: 'user', content: lastUser.text || '(attachment)' },
          ],
          { json: true, temperature: 0 },
        );
        mode = parseMode(raw) ?? 'answer';
      } catch {
        mode = 'answer'; // classification never blocks the chat
      }
    }

    const apiMsgs: ChatMsg[] = [
      { role: 'system', content: buildSystemPrompt({ mode, approvedPlan }) },
      ...toApi(history),
    ];

    const ac = new AbortController();
    abortRef.current = ac;
    setStreamText('');
    setStatus('Thinking');
    shownRef.current = 0;
    let chips: AiMsg['chips'] = [];
    let proposed: string | undefined;
    let finalText = '';
    let aborted = false;
    let failed = false;

    try {
      const tools = [
        ...(prefs.researchMode ? [BROWSER_SEARCH_TOOL] : []),
        ...READ_TOOLS,
        ...(prefs.controlEnabled ? APP_TOOLS : []),
        ...(prefs.controlEnabled ? [PROPOSE_ACTION_TOOL] : []),
      ];
      for (let round = 0; round < 6; round++) {
        const { text, toolCalls } = await groqStream(apiMsgs, {
          signal: ac.signal,
          tools: tools.length ? tools : undefined,
          onDelta: (t) => setStreamText(t),
        });
        if (!toolCalls.length) {
          finalText = text;
          break;
        }
        apiMsgs.push({ role: 'assistant', content: text, tool_calls: toolCalls });
        for (const tc of toolCalls) {
          let args: Record<string, unknown> = {};
          try { args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>; } catch { /* bad json */ }
          if (tc.function.name === 'propose_action') {
            const planId = newPlanId();
            const steps = Array.isArray(args.steps) ? args.steps.map(String).slice(0, 5) : [];
            const summary = String(args.summary ?? 'Action plan');
            addPlan({ id: planId, chatId: chat.id, summary, steps, createdAt: Date.now() });
            chips = [...(chips ?? []), {
              label: `Needs approval: ${summary}. ${steps.join(' ')}`,
              ok: true,
              detail: steps.join(' → '),
            }];
            proposed = planId;
            apiMsgs.push({
              role: 'tool', tool_call_id: tc.id, name: 'propose_action',
              content: JSON.stringify({ ok: true, plan_id: planId }),
            });
            continue;
          }
          setStatus(tc.function.name.startsWith('read') ? 'Checking your app' : 'Working on it');
          const res = await executeTool(tc.function.name, args, {
            images: lastUser?.images,
            approved: Boolean(approvedPlan),
            controlEnabled: prefs.controlEnabled,
          });
          chips = [...(chips ?? []), { label: res.label, ok: res.ok, detail: res.detail }];
          apiMsgs.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.function.name,
            content: JSON.stringify({ ok: res.ok, result: res.detail }),
          });
        }
        setStreamText('');
        setStatus('Thinking');
        finalText = text;
      }
      // let the typing finish before the reply is saved (never longer than 4 s)
      const until = Date.now() + 4000;
      while (shownRef.current < finalText.length && Date.now() < until && !document.hidden && !ac.signal.aborted) {
        await new Promise((r) => setTimeout(r, 50));
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        aborted = true;
        finalText = streamTextRef.current || finalText;
        if (finalText) finalText += ' (stopped)';
      } else {
        failed = true;
        finalText = `Something went wrong: ${e instanceof Error ? e.message : String(e)}`;
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
      setStreamText(null);
      streamTextRef.current = '';
    }

    if (!finalText && !chips?.length) finalText = aborted ? '' : 'Empty reply. Try again.';
    if (finalText === 'Empty reply. Try again.') failed = true;

    if (finalText || chips?.length) {
      const assistant: AiMsg = {
        id: msgId(),
        role: 'assistant',
        text: finalText,
        ts: Date.now(),
        chips: chips?.length ? chips : undefined,
        planId: proposed,
        error: failed,
      };
      const next = patchChat(chat.id, (c) => ({
        ...c,
        messages: [...c.messages, assistant].slice(-200),
        updatedAt: Date.now(),
      }));
      void next;
      if (prefs.readAloud && assistant.text && !assistant.error && assistant.text !== lastSpokenRef.current) {
        lastSpokenRef.current = assistant.text;
        void speak(assistant.text).then((ok) => { if (!ok) toast('Read aloud is not available on this device'); });
      }
      requestAnimationFrame(() => { atBottomRef.current = true; setAtBottom(true); scrollToEnd(true); });
    }
  };

  // live stream text kept in a ref so abort can capture it
  const streamTextRef = useRef('');
  useEffect(() => { streamTextRef.current = streamText ?? ''; }, [streamText]);

  const stop = () => abortRef.current?.abort();

  const cancelPlan = (messageId: string, planId: string) => {
    takePlan(planId);
    patchChat(chat.id, (c) => ({
      ...c,
      messages: c.messages.map((x) => (x.id === messageId
        ? { ...x, planId: undefined, chips: [{ label: 'Cancelled. Nothing was changed.', ok: true, detail: '' }] }
        : x)),
    }));
  };

  const regenerate = () => {
    if (busy || !chat.messages.length) return;
    const last = chat.messages[chat.messages.length - 1];
    if (last.role !== 'assistant') return;
    patchChat(chat.id, (c) => ({ ...c, messages: c.messages.slice(0, -1) }));
    setTimeout(() => void send({ reuse: true }), 30);
  };

  const editMsg = (m: AiMsg) => {
    if (m.role !== 'user' || busy) return;
    const idx = chat.messages.findIndex((x) => x.id === m.id);
    patchChat(chat.id, (c) => ({ ...c, messages: c.messages.slice(0, idx) }));
    setInput(m.text);
    setTimeout(grow, 0);
    toast('Editing — press send to update');
  };

  const copyMsg = (m: AiMsg) => {
    void navigator.clipboard?.writeText(m.text);
    toast('Copied');
  };

  const pickImages = async (files: FileList | File[] | null) => {
    if (!files) return;
    const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) { toast('Only images can be attached'); return; }
    try {
      const urls = await Promise.all(imgs.slice(0, MAX_ATTS - atts.length).map(fileToDataUrl));
      setAtts((a) => [...a, ...urls].slice(0, MAX_ATTS));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not read image');
    }
  };

  // wave 2: one entry point for the picker — images become thumbnails,
  // documents are read to text and travel with the next message
  const pickFiles = (files: FileList | File[] | null) => {
    if (!files) return;
    const list = Array.from(files);
    const imgs = list.filter((f) => f.type.startsWith('image/'));
    const docList = list.filter((f) => !f.type.startsWith('image/') && isDocFile(f));
    const rejected = list.length - imgs.length - docList.length;
    if (rejected > 0) toast('Unsupported file — images, PDF, CSV, TXT, MD, JSON, LOG only');
    if (imgs.length) void pickImages(imgs);
    if (docList.length) void pickDocs(docList);
  };

  const pickDocs = async (files: File[]) => {
    try {
      const out: { name: string; text: string }[] = [];
      for (const f of files.slice(0, 4 - docs.length)) {
        out.push({ name: f.name, text: await extractDocText(f) });
      }
      if (!out.length) { toast('Attachment limit reached'); return; }
      setDocs((d) => [...d, ...out]);
      toast(out.length === 1 ? `Attached ${out[0].name}` : `Attached ${out.length} files`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't read that file");
    }
  };

  // ── chat list ops ──────────────────────────────────────────────
  const startNewChat = () => {
    const c = newChat();
    persist({ chats: [c, ...store.chats].slice(0, 40), activeId: c.id });
    setListOpen(false);
  };

  const switchChat = (id: string) => {
    persist({ ...store, activeId: id });
    setListOpen(false);
    setConfirmDel(null);
    setEditingId(null);
  };

  const togglePin = (id: string) => {
    const next: AiStore = { ...store, chats: store.chats.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)) };
    persist(next);
  };

  const saveTitle = (id: string) => {
    const t = editTitle.trim();
    if (t) {
      const next: AiStore = { ...store, chats: store.chats.map((c) => (c.id === id ? { ...c, title: t.slice(0, 60) } : c)) };
      persist(next);
    }
    setEditingId(null);
  };

  const deleteChat = (id: string) => {
    if (confirmDel !== id) { setConfirmDel(id); return; }
    let chats = store.chats.filter((c) => c.id !== id);
    if (!chats.length) chats = [newChat()];
    const activeId = store.activeId === id ? chats[0].id : store.activeId;
    persist({ chats, activeId });
    void pushChatDelete(id);
    setConfirmDel(null);
    toast('Chat deleted');
  };

  // ── voice ──────────────────────────────────────────────────────
  const nativeHandle = useRef<{ remove: () => Promise<unknown> } | null>(null);
  const nativeStateHandle = useRef<{ remove: () => Promise<unknown> } | null>(null);
  const micDesiredRef = useRef(false);   // user wants dictation running
  const micStartingRef = useRef(false);  // start()/restart re-entry guard
  const micBaseRef = useRef('');         // input text when the session began
  const micHeardRef = useRef(false);     // ≥1 partial heard in this session
  const micRestartsRef = useRef(0);      // consecutive silent auto-restarts
  const micWeStoppedRef = useRef(false); // stop came from us (tap/send/unmount)
  const micSessionRef = useRef(0);       // bumps on every new session
  const micKeepRef = useRef(false);      // accept words that arrive after stop
  const micPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const removeNativeListeners = async () => {
    try { await nativeHandle.current?.remove(); } catch { /* gone */ }
    try { await nativeStateHandle.current?.remove(); } catch { /* gone */ }
    nativeHandle.current = null;
    nativeStateHandle.current = null;
  };

  const clearMicPoll = () => {
    if (micPollRef.current) { clearInterval(micPollRef.current); micPollRef.current = null; }
  };

  const stopMic = async (keepLastWords = true) => {
    const session = micSessionRef.current;
    micKeepRef.current = keepLastWords;
    micWeStoppedRef.current = true;
    micDesiredRef.current = false;
    clearMicPoll();
    if (Capacitor.isNativePlatform()) {
      setListening(false);
      try { await SpeechRecognition.stop(); } catch { /* already stopped */ }
      // the final words arrive shortly after stop
      if (keepLastWords) await new Promise((r) => setTimeout(r, 700));
      if (session !== micSessionRef.current) return; // a new session has started
      micKeepRef.current = false;
      await removeNativeListeners();
    } else {
      recRef.current?.stop();
    }
    setListening(false);
  };

  // Android ends the session itself (pause → onEndOfSpeech, silence/error →
  // onError with NO event at all). Without this, the first pause killed the
  // mic for good — "only a few words caught, then cannot turn it back on".
  const restartNativeMic = async () => {
    if (!micDesiredRef.current || micWeStoppedRef.current || micStartingRef.current) return;
    if (!micHeardRef.current) micRestartsRef.current += 1;
    if (micRestartsRef.current > 3) {
      await stopMic();
      toast('Did not hear anything — tap the mic and try again');
      return;
    }
    micStartingRef.current = true;
    try {
      await new Promise((r) => setTimeout(r, 700));
      if (!micDesiredRef.current || micWeStoppedRef.current) return;
      await removeNativeListeners();
      micBaseRef.current = inputRef.current ? `${inputRef.current} ` : '';
      micHeardRef.current = false;
      const opts = { language: 'en-US', maxResults: 5, prompt: 'Speak now', partialResults: true, popup: false };
      nativeHandle.current = await SpeechRecognition.addListener('partialResults', onNativePartial);
      nativeStateHandle.current = await SpeechRecognition.addListener('listeningState', onNativeState);
      try {
        await SpeechRecognition.start(opts);
      } catch {
        await new Promise((r) => setTimeout(r, 800));
        await SpeechRecognition.start(opts);
      }
      startMicPoll();
    } catch {
      await stopMic();
      toast('The mic stopped. Tap it to start again');
    } finally {
      micStartingRef.current = false;
    }
  };

  const onNativePartial = (data: { matches?: string[] }) => {
    const txt = data?.matches?.[0];
    if (txt && (micDesiredRef.current || micKeepRef.current)) {
      micHeardRef.current = true;
      micRestartsRef.current = 0;
      setInput(micBaseRef.current + txt);
      setTimeout(grow, 0);
    }
  };

  const onNativeState = (d: { status?: string }) => {
    if (d?.status === 'stopped' && micDesiredRef.current && !micWeStoppedRef.current) {
      void restartNativeMic();
    }
  };

  // Safety net: catch silent deaths (ERROR_SPEECH_TIMEOUT / NO_MATCH / busy)
  // that emit no listeningState event at all.
  const startMicPoll = () => {
    clearMicPoll();
    micPollRef.current = setInterval(() => {
      if (!micDesiredRef.current || micWeStoppedRef.current || micStartingRef.current) return;
      void (async () => {
        try {
          const st = await SpeechRecognition.isListening();
          if (!st.listening) await restartNativeMic();
        } catch { /* next tick */ }
      })();
    }, 1100);
  };

  const startNativeMic = async () => {
    if (micStartingRef.current) return;
    micStartingRef.current = true;
    try {
      // clean slate — a leftover session makes the next start() fail
      try {
        const st = await SpeechRecognition.isListening();
        if (st.listening) { await SpeechRecognition.stop(); await new Promise((r) => setTimeout(r, 400)); }
      } catch { /* not listening */ }
      await removeNativeListeners();
      micWeStoppedRef.current = false;
      micBaseRef.current = inputRef.current ? `${inputRef.current} ` : '';
      micHeardRef.current = false;
      micRestartsRef.current = 0;
      micSessionRef.current += 1;
      micKeepRef.current = false;
      nativeHandle.current = await SpeechRecognition.addListener('partialResults', onNativePartial);
      nativeStateHandle.current = await SpeechRecognition.addListener('listeningState', onNativeState);
      const opts = { language: 'en-US', maxResults: 5, prompt: 'Speak now', partialResults: true, popup: false };
      try {
        await SpeechRecognition.start(opts);
      } catch {
        // recognizer still busy — stop, breathe, retry once
        try { await SpeechRecognition.stop(); } catch { /* noop */ }
        await new Promise((r) => setTimeout(r, 600));
        await SpeechRecognition.start(opts);
      }
      startMicPoll();
      setListening(true);
    } catch (e) {
      setListening(false);
      micDesiredRef.current = false;
      await removeNativeListeners();
      toast(`Mic: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      micStartingRef.current = false;
    }
  };

  // app sent to the background: stop listening and talking
  useEffect(() => {
    const onHide = () => {
      if (!document.hidden) return;
      if (micDesiredRef.current) void stopMic(false);
      void stopSpeaking();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  // unmount: release the recognizer
  useEffect(() => () => {
    micWeStoppedRef.current = true;
    micDesiredRef.current = false;
    micKeepRef.current = false;
    void stopSpeaking();
    clearMicPoll();
    if (Capacitor.isNativePlatform()) {
      try { void SpeechRecognition.stop(); } catch { /* gone */ }
      void removeNativeListeners();
    }
  }, []);

  const mic = async () => {
    if (listening || micDesiredRef.current) {
      await stopMic();
      return;
    }
    await stopSpeaking(); // otherwise the mic hears the reply

    // ── APK: native recognizer (WebView has no webkitSpeechRecognition) ──
    if (Capacitor.isNativePlatform()) {
      try {
        let perm = await SpeechRecognition.checkPermissions();
        if (perm.speechRecognition !== 'granted') {
          perm = await SpeechRecognition.requestPermissions();
        }
        if (perm.speechRecognition !== 'granted') {
          toast('Microphone permission denied — allow it for Sprint Command in Android settings');
          return;
        }
        micDesiredRef.current = true;
        await startNativeMic();
      } catch (e) {
        micDesiredRef.current = false;
        setListening(false);
        toast(`Mic: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    // ── PWA: browser speech (Chrome/Brave) ──
    const SR = (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown });
    const Ctor = (SR.SpeechRecognition ?? SR.webkitSpeechRecognition) as
      | (new () => { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void;
          onresult: (e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
          onend: () => void; onerror: (e: { error: string }) => void })
      | undefined;
    if (!Ctor) {
      toast("Voice input isn't supported in this browser — try Chrome or Brave on desktop");
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      const base = input ? `${input} ` : '';
      rec.onresult = (e) => {
        let txt = '';
        for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
        setInput(base + txt);
        setTimeout(grow, 0);
      };
      rec.onend = () => { setListening(false); recRef.current = null; };
      rec.onerror = (ev) => { setListening(false); toast(`Mic: ${ev.error}`); };
      rec.start();
      recRef.current = rec;
      setListening(true);
    } catch {
      toast('Could not start the microphone');
    }
  };

  const toggleResearch = () => {
    const next = { ...prefs, researchMode: !prefs.researchMode };
    setPrefs(next);
    toast(next.researchMode ? 'Web research on — the model can search the web' : 'Web research off');
  };

  const toggleReadAloud = () => {
    const next = { ...prefs, readAloud: !prefs.readAloud };
    setPrefs(next);
    if (!next.readAloud) void stopSpeaking();
    toast(next.readAloud ? 'Replies will be read aloud' : 'Read-aloud off');
  };

  const visibleChats = filterChats(sortChats(store.chats), query);
  const isVision = showVision;

  // ── Claude-style home: fresh install / only an empty chat → greeting screen ──
  const isHome = chat.messages.length === 0 && streamText === null;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  const composerEl = (
      <div className="ai-composer">
        {docs.length > 0 && (
          <div className="flex gap-2 mb-2 flex-wrap">
            {docs.map((d, j) => (
              <div key={j} className="relative">
                <div className="ai-doc-chip"><FileText size={13} /> {d.name}</div>
                <button
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-danger text-cream grid place-items-center"
                  onClick={() => setDocs((x) => x.filter((_, k) => k !== j))}
                  aria-label="Remove attachment"
                ><X size={11} /></button>
              </div>
            ))}
          </div>
        )}
        {atts.length > 0 && (
          <div className="flex gap-2 mb-2 flex-wrap">
            {atts.map((u, j) => (
              <div key={j} className="relative">
                <img src={u} alt="attachment" className="w-16 h-16 object-cover rounded-lg border border-green/50" />
                <button
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-danger text-cream grid place-items-center"
                  onClick={() => setAtts((a) => a.filter((_, k) => k !== j))}
                  aria-label="Remove attachment"
                ><X size={11} /></button>
              </div>
            ))}
          </div>
        )}
        <div className="ai-inputrow">
          <input
            ref={fileRef}
            type="file"
            accept="image/*,.pdf,.csv,.tsv,.txt,.md,.json,.log,.yaml,.yml"
            multiple
            hidden
            onChange={(e) => { pickFiles(e.target.files); e.target.value = ''; }}
          />
          <button className="ai-icon" onClick={() => fileRef.current?.click()} title="Attach image or document" disabled={atts.length >= MAX_ATTS && docs.length >= 4}>
            <Paperclip size={18} />
          </button>
          <textarea
            ref={taRef}
            className="ai-textarea"
            rows={1}
            placeholder={isHome ? 'How can I help your sprint?' : isVision ? 'Ask about the image…' : `Message ${ASSISTANT_NAME}`}
            value={input}
            onChange={(e) => { setInput(e.target.value); grow(); }}
            onFocus={() => { atBottomRef.current = true; setAtBottom(true); requestAnimationFrame(() => scrollToEnd()); }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData?.files ?? []);
              if (files.some((f) => f.type.startsWith('image/') || isDocFile(f))) {
                e.preventDefault();
                pickFiles(files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
            }}
          />
          <button className={`ai-icon ${listening ? 'text-danger' : ''}`} onClick={mic} title="Voice input">
            {listening ? <MicOff size={18} /> : <Mic size={18} />}
          </button>
          {busy ? (
            <button className="ai-send" onClick={stop} aria-label="Stop"><Square size={13} /></button>
          ) : (
            <button
              className="ai-send"
              disabled={!input.trim() && atts.length === 0 && docs.length === 0}
              onClick={() => void send()}
              aria-label="Send"
            ><ArrowUp size={17} /></button>
          )}
        </div>
      </div>
  );

  const drawerEl = (
      <Drawer open={listOpen} title="Chats" onClose={() => { setListOpen(false); setConfirmDel(null); setEditingId(null); }}>
        <input
          className="input mb-2"
          placeholder="Search chats…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn btn-primary w-full mb-2" onClick={startNewChat}>
          <Plus size={14} /> New chat
        </button>
        <div className="flex flex-col gap-1.5 max-h-[46vh] overflow-y-auto pr-1">
          {visibleChats.map((c) => (
            <div
              key={c.id}
              className={`rounded-xl border px-3 py-2.5 flex items-center gap-2 ${
                c.id === store.activeId ? 'border-green/60 bg-green-deep/10' : 'border-line bg-surface-2'
              }`}
            >
              <button className="flex-1 min-w-0 text-left" onClick={() => switchChat(c.id)}>
                {editingId === c.id ? (
                  <input
                    className="input !py-1 w-full"
                    value={editTitle}
                    autoFocus
                    onChange={(e) => setEditTitle(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveTitle(c.id); if (e.key === 'Escape') setEditingId(null); }}
                    onBlur={() => saveTitle(c.id)}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <>
                    <div className="text-[13.5px] font-medium truncate">
                      {c.pinned && <Pin size={12} className="inline mr-1" />}{c.title}
                    </div>
                    <div className="text-[11px] font-mono text-muted">
                      {c.messages.length} msg{s(c.messages.length)} · {new Date(c.updatedAt).toLocaleDateString()}
                    </div>
                  </>
                )}
              </button>
              <button className="ai-icon !p-1.5" onClick={() => togglePin(c.id)} title={c.pinned ? 'Unpin' : 'Pin'}>
                {c.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              </button>
              <button
                className="ai-icon !p-1.5"
                onClick={() => { setEditingId(c.id); setEditTitle(c.title); }}
                title="Rename"
              ><Pencil size={14} /></button>
              <button
                className={`ai-icon !p-1.5 ${confirmDel === c.id ? 'text-danger' : ''}`}
                onClick={() => deleteChat(c.id)}
                title={confirmDel === c.id ? 'Tap again to delete' : 'Delete'}
              ><Trash2 size={14} /></button>
            </div>
          ))}
          {visibleChats.length === 0 && (
            <p className="text-[13px] text-muted text-center py-4">No chats match “{query}”</p>
          )}
        </div>
      </Drawer>
  );

  if (isHome) {
    const recent = sortChats(store.chats).filter((c) => c.messages.length > 0).slice(0, 5);
    return (
      <div className="ai-page ai-home">
        <div className="ai-home-bar">
          <button className="ai-icon" onClick={() => setListOpen(true)} title="Chats"><List size={17} /></button>
          <span className="ai-home-pill">Day {selectedDay} of 84</span>
          <button
            className="ai-icon"
            onClick={toggleResearch}
            title={prefs.researchMode ? 'Web research: ON — tap to disable' : 'Web research: OFF — tap to enable'}
            aria-pressed={prefs.researchMode}
          >
            <Globe size={17} className={prefs.researchMode ? 'text-green' : ''} />
          </button>
        </div>

        <div className="ai-home-center">
          <FlameLogo className="w-14 h-14" />
          <h1 className="ai-home-h1">{greeting}, David</h1>
          <p className="text-muted text-[13px] mt-1">{ASSISTANT_NAME} is here</p>
          <div className="ai-home-pill2">
            {GROQ_MODEL.replace('openai/', '')} · {prefs.controlEnabled ? 'control ON' : 'control OFF'} · {prefs.researchMode ? 'web ON' : 'web OFF'}
          </div>
          {!hasKey && (
            <p className="text-amber text-[12.5px] mt-4 max-w-[320px]">
              No Groq key yet — add it in <b>Settings → Groq AI</b> (free at console.groq.com).
            </p>
          )}
        </div>

        <div className="ai-home-bottom">
          {composerEl}
          {recent.length > 0 && (
            <div className="ai-home-recents">
              <div className="ai-home-recents-t">Recent chats</div>
              {recent.map((c) => (
                <button key={c.id} className="ai-home-row" onClick={() => switchChat(c.id)}>
                  <span className="truncate flex-1 text-left">{c.title}</span>
                  <span className="text-[10.5px] font-mono text-muted shrink-0">{hhmm(c.updatedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {drawerEl}
      </div>
    );
  }

  return (
    <div className="ai-page">
      {/* header */}
      <div className="ai-head">
        <button className="c-back" onClick={() => navigate('/')} aria-label="Back"><ChevronLeft size={16} /></button>
        <button className="ai-icon !p-1.5" onClick={() => setListOpen(true)} title="Chats"><List size={17} /></button>
        <FlameLogo className="w-6 h-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="font-display font-bold text-[15px] leading-tight truncate">
            {chat.title}
          </div>
          <div className="text-[10.5px] font-mono text-muted truncate">
            {[
              GROQ_MODEL.replace('openai/', ''),
              isVision ? 'vision' : '',
            ].filter(Boolean).join(' · ')}
          </div>
        </div>
        <span
          className="ai-icon"
          title={`AI control ${prefs.controlEnabled ? 'ON — from Settings' : 'OFF — from Settings'}`}
          aria-label={`AI control ${prefs.controlEnabled ? 'on' : 'off'}`}
        >
          <Bot size={15} className={prefs.controlEnabled ? 'text-green' : 'text-muted'} />
        </span>
        <button
          className="ai-icon"
          onClick={toggleResearch}
          title={prefs.researchMode ? 'Web research: ON — tap to disable' : 'Web research: OFF — tap to enable'}
          aria-pressed={prefs.researchMode}
        >
          <Globe size={17} className={prefs.researchMode ? 'text-green' : ''} />
        </button>
        <button className="ai-icon" onClick={toggleReadAloud} title="Read replies aloud">
          {prefs.readAloud ? <Volume2 size={17} className="text-green" /> : <VolumeX size={17} />}
        </button>
        <button className="c-pill" onClick={startNewChat} title="New chat"><Plus size={13} /> New</button>
      </div>

      {/* messages */}
      <div className="ai-scroll" ref={scrollRef} onScroll={onScroll}>
        {chat.messages.length === 0 && streamText === null && (
          <div className="ai-empty">
            <FlameLogo className="w-12 h-12 mx-auto" />
            <h2 className="font-display font-bold text-[22px] mt-3">I'm {ASSISTANT_NAME}. How can I help?</h2>
            <p className="text-[13px] text-muted mt-1 max-w-[380px] mx-auto">
              I know your day, tasks and money goal — and with control ON I can mark tasks done,
              log touches, and file your photos to the right Evidence slot.
            </p>
            <div className="grid gap-2 mt-5 max-w-[440px] mx-auto w-full">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="ai-chip" onClick={() => void send({ text: s })}>{s}</button>
              ))}
            </div>
            {!hasKey && (
              <p className="text-[12px] text-amber mt-4">
                No Groq key yet — add it in <b>Settings → Groq AI</b> (free at console.groq.com).
              </p>
            )}
          </div>
        )}

        {chat.messages.map((m, i) => (
          <div key={m.id} className={m.role === 'user' ? 'ai-row-user' : 'ai-row-ai'}>
            {m.role === 'user' ? (
              <div className="ai-bubble-user">
                {m.images && m.images.length > 0 && (
                  <div className="flex gap-1.5 flex-wrap mb-1.5">
                    {m.images.map((u, j) => (
                      <img key={j} src={u} alt="attached" className="w-24 h-24 object-cover rounded-lg border border-line" />
                    ))}
                  </div>
                )}
                {m.text && <span className="whitespace-pre-wrap">{/^APPROVED p\w+$/.test(m.text) ? 'Approved' : m.text}</span>}
                <div className="ai-meta">
                  {hhmm(m.ts)}
                  <button onClick={() => editMsg(m)} title="Edit"><Pencil size={11} /></button>
                </div>
              </div>
            ) : (
              <div className="ai-assistant">
                <div className="ai-name">{ASSISTANT_NAME}</div>
                {m.chips && m.chips.length > 0 && (
                  <div className="flex flex-col gap-1.5 mb-2">
                    {m.chips.map((c, j) => (
                      <div
                        key={j}
                        className={`ai-chiprow ${c.ok ? 'ok' : 'bad'}`}
                        title={c.detail}
                      >
                        {c.ok ? '✓' : '!'} {c.label}
                      </div>
                    ))}
                  </div>
                )}
                {m.text && <RenderMd text={m.text} />}
                {m.planId && loadPlans().some((x) => x.id === m.planId) && (
                  <div className="flex gap-2 mt-2" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
                    <button className="btn btn-primary" disabled={busy} onClick={() => void send({ text: `APPROVED ${m.planId}` })}>Approve</button>
                    <button className="btn" disabled={busy} onClick={() => cancelPlan(m.id, m.planId!)}>Cancel</button>
                  </div>
                )}
                {m.text && <ArtifactCards text={m.text} onOpen={setArtifact} />}
                <div className="ai-meta">
                  {hhmm(m.ts)}
                  <button onClick={() => copyMsg(m)} title="Copy"><Copy size={11} /></button>
                  {i === chat.messages.length - 1 && chat.messages[i - 1]?.role === 'user' && (
                    <button onClick={regenerate} title="Regenerate"><RefreshCw size={11} /></button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}

        {streamText !== null && (
          <div className="ai-row-ai">
            <div className="ai-assistant">
              <div className="ai-name">{ASSISTANT_NAME}</div>
              <StreamingReply
                text={streamText}
                status={status}
                shownRef={shownRef}
                onGrow={() => { if (atBottomRef.current) scrollToEnd(); }}
              />
            </div>
          </div>
        )}

        {!atBottom && (
          <button className="ai-jump" onClick={() => { atBottomRef.current = true; setAtBottom(true); scrollToEnd(true); }} aria-label="Jump to latest">
            <ArrowDown size={16} />
          </button>
        )}
      </div>

      {composerEl}

      {drawerEl}

      {artifact && <ArtifactView artifact={artifact} onClose={() => setArtifact(null)} />}
    </div>
  );
}

function s(n: number): string {
  return n === 1 ? '' : 's';
}
