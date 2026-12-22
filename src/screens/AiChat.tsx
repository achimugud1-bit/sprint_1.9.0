import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Copy, Globe, Menu, Mic, MicOff, MoreHorizontal, Paperclip, Pin, Plus, RefreshCw, Search, Square, Volume2, X, FileText } from 'lucide-react';
import { useStore } from '../store/useStore';
import { buildSystemPrompt, CLASSIFIER_PROMPT } from '../lib/aiPrompt';
import {
  BROWSER_SEARCH_TOOL, GROQ_MODEL, GROQ_VISION_MODEL, groqChat, groqStream,
  type ChatMsg, type ContentPart,
} from '../lib/groq';
import { parseApproval, parseMode, type ChatMode } from '../lib/artifacts';
import { addPlan, loadPlans, takePlan, type PendingPlan } from '../lib/plans';
import { speak, stopSpeaking } from '../lib/speech';
import { APP_TOOLS, READ_TOOLS, executeTool, prepareApproval, requiresApproval } from '../lib/aiTools';
import { loadAiPrefs, saveAiPrefs, type AiPrefs } from '../lib/aiPrefs';
import {
  activeChat, deriveTitle, filterChats, hasChatContent, loadAiStore, msgId, newChat,
  onAiChatsChanged, sameTranscript, saveAiStore, sortChats, type AiMsg, type AiStore,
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
import ChatSidebar from '../components/ChatSidebar';
import UserChatMessage from '../components/UserChatMessage';

const MAX_ATTS = 3;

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
  const [chatMenuId, setChatMenuId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<AiPrefs>(() => loadAiPrefs());
  const [atBottom, setAtBottom] = useState(true);
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [listening, setListening] = useState(false);
  const inputRef = useRef('');
  const drafts = useRef(new Map<string, { text: string; images: string[]; docs: typeof docs; editId: string | null }>());

  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const executingApproval = useRef(false);
  const mountedRef = useRef(false);
  const atBottomRef = useRef(true);
  const recRef = useRef<{ start(): void; stop(): void } | null>(null);
  const lastSpokenRef = useRef<string>('');

  const chat = activeChat(store);
  const hasKey = Boolean(localStorage.getItem('sc.groq.key'));
  // Async replies read the latest snapshot of this mounted screen, not the send-time closure.
  const storeRef = useRef(store);

  const persist = (next: AiStore, changedId?: string) => {
    if (!mountedRef.current) return;
    storeRef.current = next;
    setStore(next);
    saveAiStore(next);
    const changed = next.chats.find((x) => x.id === changedId);
    if (changed) void pushChat(changed);
  };

  const patchChat = (id: string, fn: (c: typeof chat) => typeof chat) => {
    const prev = storeRef.current;
    const next: AiStore = {
      ...prev,
      chats: sortChats(prev.chats.map((c) => (c.id === id ? fn(c) : c))),
    };
    persist(next, id);
  };

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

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
  useEffect(() => onAiChatsChanged(() => {
    const next = loadAiStore();
    // Local images aren't serialized. Keep them for messages still present after a sync.
    const images = new Map(storeRef.current.chats.flatMap((c) => c.messages.filter((m) => m.images?.length).map((m) => [m.id, m.images] as const)));
    for (const c of next.chats) for (const m of c.messages) {
      const localImages = images.get(m.id);
      if (localImages && !m.images) m.images = localImages;
    }
    if (next.activeId !== storeRef.current.activeId) {
      abortRef.current?.abort();
      if (micDesiredRef.current || recRef.current) void stopMic(false);
      drafts.current.clear();
      setEditingMessageId(null);
      setInput('');
      setAtts([]);
      setDocs([]);
    }
    storeRef.current = next;
    setStore(next);
  }), []);

  const scrollToEnd = (smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
  };

  useLayoutEffect(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    scrollToEnd();
  }, [chat.id]);

  // Follow when the transcript changes or the keyboard/composer resizes, but never
  // steal the reading position from someone looking at older messages.
  useLayoutEffect(() => {
    if (atBottomRef.current) scrollToEnd();
  }, [chat.messages, streamText]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !window.ResizeObserver) return;
    const observer = new ResizeObserver(() => { if (atBottomRef.current) scrollToEnd(); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [chat.messages.length > 0]);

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
  const send = async (retry?: { history: AiMsg[]; replaceId?: string }) => {
    if (abortRef.current || executingApproval.current) return;
    const text = input.trim();
    const approval = retry ? null : parseApproval(text);
    if (approval?.approved && approval.planId) {
      const message = chat.messages.find((m) => m.planId === approval.planId);
      if (!message) { toast('No pending approval in this chat.'); return; }
      await approvePlan(message.id, approval.planId);
      return;
    }
    if (!retry && !hasChatContent(text, atts.length, docs.length)) return;
    if (!localStorage.getItem('sc.groq.key')) {
      toast('Add your Groq key first: Settings → Groq AI');
      return;
    }
    const active = activeChat(storeRef.current);
    if (active.id !== chat.id || !sameTranscript(active.messages, chat.messages)) {
      toast('This chat changed. Your draft was kept.');
      return;
    }
    const prior = editingMessageId ? chat.messages.findIndex((m) => m.id === editingMessageId) : -1;
    if (!retry && editingMessageId && prior < 0) {
      setEditingMessageId(null);
      toast('That message changed on another device. Your text is still in the draft.');
      return;
    }
    if (listening || micDesiredRef.current || recRef.current) void stopMic(false);
    void stopSpeaking();

    const ac = new AbortController();
    abortRef.current = ac;
    const chatId = chat.id;
    const lastUser: AiMsg = retry ? retry.history[retry.history.length - 1] : {
      id: msgId(), role: 'user', text,
      images: atts.length ? [...atts] : undefined,
      docs: docs.length ? [...docs] : undefined,
      ts: Date.now(),
    };
    const history = retry?.history ?? [...(prior < 0 ? chat.messages : chat.messages.slice(0, prior)), lastUser].slice(-200);
    if (!retry) {
      const title = chat.title === 'New chat' ? deriveTitle(text || docs[0]?.name || 'Image') : chat.title;
      atBottomRef.current = true;
      setAtBottom(true);
      patchChat(chatId, (c) => ({ ...c, title, messages: history, updatedAt: Date.now() }));
      setEditingMessageId(null);
      setInput('');
      setAtts([]);
      setDocs([]);
    }

    setBusy(true);
    setStreamText('');
    setStatus('Thinking');
    shownRef.current = 0;
    streamTextRef.current = '';
    let chips: AiMsg['chips'] = [];
    let proposed: string | undefined;
    let finalText = '';
    let aborted = false;
    let failed = false;
    const expected = retry ? chat.messages : history;
    const matchesTurn = () => sameTranscript(storeRef.current.chats.find((c) => c.id === chatId)?.messages, expected);
    const checkTurn = () => {
      if (!matchesTurn()) ac.abort();
      ac.signal.throwIfAborted();
    };

    try {
      let mode: ChatMode = 'answer';
      if (lastUser.text) {
        try {
          const raw = await groqChat([
            { role: 'system', content: CLASSIFIER_PROMPT },
            { role: 'user', content: lastUser.text },
          ], { json: true, temperature: 0, signal: ac.signal });
          mode = parseMode(raw) ?? 'answer';
        } catch { ac.signal.throwIfAborted(); /* Unknown intent is read-only. */ }
      }
      const turnPrefs = loadAiPrefs();
      const canWrite = mode === 'action' && !retry && turnPrefs.controlEnabled;
      const tools = mode === 'chat' ? [] : [
        ...(turnPrefs.researchMode ? [BROWSER_SEARCH_TOOL] : []),
        ...READ_TOOLS,
        ...(canWrite ? APP_TOOLS : []),
      ];
      const allowedCalls = new Set(tools.flatMap((tool) => tool.function ? [tool.function.name] : []));
      const apiMsgs: ChatMsg[] = [
        { role: 'system', content: buildSystemPrompt({ mode: retry && mode === 'action' ? 'answer' : mode }) },
        ...toApi(history),
      ];
      let completed = false;
      for (let round = 0; round < 6; round++) {
        checkTurn();
        const { text: response, toolCalls } = await groqStream(apiMsgs, {
          signal: ac.signal,
          tools,
          onDelta: (value) => { streamTextRef.current = value; setStreamText(value); },
        });
        checkTurn();
        if (!toolCalls.length) { finalText = response; completed = true; break; }
        apiMsgs.push({ role: 'assistant', content: response, tool_calls: toolCalls });
        for (const tc of toolCalls) {
          checkTurn();
          const name = tc.function.name;
          let args: Record<string, unknown> | undefined;
          try {
            const value: unknown = JSON.parse(tc.function.arguments || '{}');
            if (value && typeof value === 'object' && !Array.isArray(value)) args = value as Record<string, unknown>;
          } catch { /* Invalid arguments are never executed. */ }
          if (!args || !allowedCalls.has(name)) {
            apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: false, result: 'This tool or its arguments are not allowed for this reply.' }) });
            continue;
          }
          if (requiresApproval(name, args)) {
            const plan = loadAiPrefs().controlEnabled ? prepareApproval(name, args, chatId) : null;
            if (plan && addPlan(plan)) {
              proposed = plan.id;
              finalText = 'Review this change before approving it.';
            } else {
              failed = true;
              finalText = 'I couldn’t prepare that change for approval. Nothing was applied for that request.';
            }
            break;
          }
          setStatus(name.startsWith('read') ? 'Checking your app' : 'Working on it');
          const res = await executeTool(name, args, {
            images: lastUser.images,
            controlEnabled: canWrite && loadAiPrefs().controlEnabled,
          });
          ac.signal.throwIfAborted();
          if (!name.startsWith('read')) chips = [...(chips ?? []), { label: res.label, ok: res.ok, detail: res.detail }];
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: res.ok, result: res.detail }) });
        }
        if (proposed || failed) break;
        setStreamText('');
        streamTextRef.current = '';
        setStatus('Thinking');
      }
      if (!completed && !proposed && !failed) {
        failed = true;
        finalText = 'I reached the limit for checking the app. Try a more specific request.';
      }
      // let the typing finish before the reply is saved (never longer than 4 s)
      const until = Date.now() + 4000;
      while (!proposed && !failed && streamTextRef.current === finalText && shownRef.current < finalText.length
        && Date.now() < until && !document.hidden && !ac.signal.aborted) {
        await new Promise((r) => setTimeout(r, 50));
      }
      ac.signal.throwIfAborted();
    } catch (e) {
      if (ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
        aborted = true;
        finalText = streamTextRef.current || finalText;
        if (finalText) finalText += ' (stopped)';
      } else {
        failed = true;
        finalText = `Something went wrong: ${e instanceof Error ? e.message : String(e)}`;
      }
    } finally {
      abortRef.current = null;
      if (mountedRef.current) {
        setBusy(false);
        setStreamText(null);
      }
      streamTextRef.current = '';
    }

    if (!mountedRef.current || !matchesTurn()) {
      if (proposed) takePlan(proposed);
      if (mountedRef.current) toast('This chat changed elsewhere. The unfinished reply was not saved.');
      return;
    }
    if (!finalText.trim() && !chips?.length) finalText = aborted ? '' : 'Empty reply. Try again.';
    if (finalText === 'Empty reply. Try again.') failed = true;
    if (retry && (failed || aborted)) {
      toast(retry.replaceId
        ? (aborted ? 'Stopped. The original reply was kept.' : 'Could not retry. The original reply was kept.')
        : (aborted ? 'Reply stopped.' : 'Could not get a reply. Try again.'));
      return;
    }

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
      patchChat(chatId, (c) => ({
        ...c,
        messages: retry?.replaceId
          ? c.messages.map((m) => m.id === retry.replaceId ? assistant : m)
          : [...c.messages, assistant].slice(-200),
        updatedAt: Date.now(),
      }));
      if (loadAiPrefs().readAloud && assistant.text && !assistant.error && assistant.text !== lastSpokenRef.current) {
        lastSpokenRef.current = assistant.text;
        void speak(assistant.text).then((ok) => { if (!ok) toast('Read aloud is not available on this device'); });
      }
    }
  };

  const streamTextRef = useRef('');
  const stop = () => abortRef.current?.abort();

  const resolvePlan = (messageId: string, result: { label: string; ok: boolean; detail?: string }, text: string) => {
    patchChat(chat.id, (c) => ({
      ...c, updatedAt: Date.now(),
      messages: c.messages.map((m) => m.id === messageId
        ? { ...m, text, planId: undefined, chips: [...(m.chips ?? []), result] }
        : m),
    }));
  };

  const approvePlan = async (messageId: string, planId: string) => {
    if (abortRef.current || executingApproval.current) return;
    if (!loadAiPrefs().controlEnabled) { toast('AI control is off. Nothing was changed.'); return; }
    const plan = takePlan(planId, chat.id);
    if (!plan?.operation) {
      toast('This approval is no longer available. Ask again to review the exact change.');
      return;
    }
    executingApproval.current = true;
    setBusy(true);
    try {
      const result = await executeTool(plan.operation.name, plan.operation.args, { approval: plan, controlEnabled: true });
      if (mountedRef.current) resolvePlan(messageId, result, result.ok ? 'The approved change was applied.' : 'The proposed change was not applied.');
      else toast(result.label);
    } catch {
      toast('Could not finish applying that change. Check the app before trying again.');
    } finally {
      executingApproval.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const cancelPlan = (messageId: string, planId: string) => {
    if (abortRef.current || executingApproval.current) return;
    if (!takePlan(planId, chat.id)) { toast('This approval is no longer available.'); return; }
    resolvePlan(messageId, { label: 'Cancelled', ok: true }, 'The proposed change was not applied.');
  };

  const regenerate = () => {
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.planId || last.chips?.length) return;
    const history = last.role === 'assistant' ? chat.messages.slice(0, -1) : chat.messages;
    const source = history[history.length - 1];
    if (source?.role !== 'user') return;
    if (source.hadImages && !source.images?.length) {
      toast('The original image is not saved. Attach it again and send a new message.');
      return;
    }
    void send({ history, replaceId: last.role === 'assistant' ? last.id : undefined });
  };

  const editMsg = (m: AiMsg) => {
    if (m.role !== 'user' || busy) return;
    if (input.trim() || atts.length || docs.length) { toast('Send or clear your current draft before editing another message.'); return; }
    setEditingMessageId(m.id);
    setInput(m.text);
    setAtts(m.images ?? []);
    setDocs(m.docs ?? []);
    taRef.current?.focus();
  };

  const copyMsg = (m: AiMsg) => {
    void navigator.clipboard?.writeText(m.text);
    toast('Copied');
  };

  const pickImages = async (files: FileList | File[] | null) => {
    if (!files) return;
    const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) { toast('Only images can be attached'); return; }
    const targetId = chat.id;
    try {
      const urls = await Promise.all(imgs.slice(0, MAX_ATTS - atts.length).map(fileToDataUrl));
      if (!mountedRef.current) return;
      if (storeRef.current.activeId !== targetId) { toast('Chat changed. Select the images again in the original chat.'); return; }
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
    const targetId = chat.id;
    try {
      const out: { name: string; text: string }[] = [];
      for (const f of files.slice(0, 4 - docs.length)) {
        out.push({ name: f.name, text: await extractDocText(f) });
      }
      if (!out.length) { toast('Attachment limit reached'); return; }
      if (!mountedRef.current) return;
      if (storeRef.current.activeId !== targetId) { toast('Chat changed. Select the files again in the original chat.'); return; }
      setDocs((d) => [...d, ...out].slice(0, 4));
      toast(out.length === 1 ? `Attached ${out[0].name}` : `Attached ${out.length} files`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't read that file");
    }
  };

  // ── chat list ops ──────────────────────────────────────────────
  const closeSidebar = () => {
    setListOpen(false);
    setConfirmDel(null);
    setEditingId(null);
    setChatMenuId(null);
  };

  const restoreDraft = (id: string) => {
    if (listening || micDesiredRef.current || recRef.current) void stopMic(false);
    void stopSpeaking();
    drafts.current.set(chat.id, { text: input, images: atts, docs, editId: editingMessageId });
    const draft = drafts.current.get(id);
    setInput(draft?.text ?? '');
    setAtts(draft?.images ?? []);
    setDocs(draft?.docs ?? []);
    setEditingMessageId(draft?.editId ?? null);
  };

  const startNewChat = () => {
    if (abortRef.current || executingApproval.current) return;
    const c = newChat();
    restoreDraft(c.id);
    persist({ chats: [c, ...storeRef.current.chats].slice(0, 40), activeId: c.id }, c.id);
    closeSidebar();
  };

  const switchChat = (id: string) => {
    if (abortRef.current || executingApproval.current) return;
    if (id !== chat.id) {
      restoreDraft(id);
      persist({ ...storeRef.current, activeId: id });
    }
    closeSidebar();
  };

  const togglePin = (id: string) => {
    patchChat(id, (c) => ({ ...c, pinned: !c.pinned, updatedAt: Date.now() }));
    setChatMenuId(null);
  };

  const saveTitle = (id: string) => {
    const t = editTitle.trim();
    if (t) {
      patchChat(id, (c) => ({ ...c, title: t.slice(0, 60), updatedAt: Date.now() }));
    }
    setEditingId(null);
  };

  const deleteChat = (id: string) => {
    if (abortRef.current || executingApproval.current) return;
    if (confirmDel !== id) { setConfirmDel(id); return; }
    const current = storeRef.current;
    let chats = current.chats.filter((c) => c.id !== id);
    if (!chats.length) chats = [newChat()];
    const activeId = current.activeId === id ? chats[0].id : current.activeId;
    if (activeId !== current.activeId) restoreDraft(activeId);
    drafts.current.delete(id);
    persist({ chats, activeId });
    void pushChatDelete(id);
    setConfirmDel(null);
    setChatMenuId(null);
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
      const rec = recRef.current;
      if (!keepLastWords) recRef.current = null; // Ignore late results after a send or chat switch.
      try { rec?.stop(); } catch { /* already stopped */ }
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
      if (micDesiredRef.current || recRef.current) void stopMic(false);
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
    } else {
      const rec = recRef.current;
      recRef.current = null;
      try { rec?.stop(); } catch { /* already stopped */ }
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
        if (recRef.current !== rec) return;
        let txt = '';
        for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
        setInput(base + txt);
        setTimeout(grow, 0);
      };
      rec.onend = () => { if (recRef.current === rec) { setListening(false); recRef.current = null; } };
      rec.onerror = (ev) => { if (recRef.current === rec) { recRef.current = null; setListening(false); toast(`Mic: ${ev.error}`); } };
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
  const plansById = new Map(loadPlans().filter((p) => p.chatId === chat.id && p.operation).map((p) => [p.id, p]));
  const isHome = chat.messages.length === 0 && streamText === null;
  useLayoutEffect(grow, [input]);

  const composerEl = (
      <div className="ai-composer">
        {editingMessageId && <div className="flex items-center justify-between px-2 text-xs text-muted">
          <span>Editing a message. Sending replaces the conversation after it.</span>
          <button className="ai-icon" aria-label="Cancel edit" onClick={() => { setEditingMessageId(null); setInput(''); setAtts([]); setDocs([]); }}><X size={15} /></button>
        </div>}
        {(docs.length > 0 || atts.length > 0) && (
          <div className="ai-composer-files">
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
          <button className="ai-icon" onClick={() => fileRef.current?.click()} aria-label="Attach image or document" title="Attach image or document" disabled={atts.length >= MAX_ATTS && docs.length >= 4}>
            <Paperclip size={18} />
          </button>
          <textarea
            ref={taRef}
            className="ai-textarea"
            rows={1}
            placeholder={atts.length ? 'Ask about the image…' : `Message ${ASSISTANT_NAME}`}
            aria-label={`Message ${ASSISTANT_NAME}`}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData?.files ?? []);
              if (files.some((f) => f.type.startsWith('image/') || isDocFile(f))) {
                e.preventDefault();
                pickFiles(files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }}
          />
          <button className={`ai-icon ${listening ? 'text-danger' : ''}`} onClick={mic} aria-pressed={listening} aria-label="Voice input" title="Voice input">
            {listening ? <MicOff size={18} /> : <Mic size={18} />}
          </button>
          {busy ? (
            <button className="ai-send" disabled={streamText === null} onClick={stop} aria-label={streamText === null ? 'Applying approved change' : 'Stop reply'}><Square size={13} /></button>
          ) : (
            <button
              className="ai-send"
              disabled={!hasChatContent(input, atts.length, docs.length)}
              onClick={() => void send()}
              aria-label="Send"
            ><ArrowUp size={17} /></button>
          )}
        </div>
      </div>
  );

  const chatGroup = (label: string, pinned: boolean) => {
    const chats = visibleChats.filter((c) => Boolean(c.pinned) === pinned);
    if (!chats.length) return null;
    return <section aria-label={label} className="mb-3">
      <h3 className="px-2 py-1.5 text-xs font-semibold text-muted">{label}</h3>
      {chats.map((c) => <div key={c.id}>
        <div className="ai-sidebar-row" data-active={c.id === store.activeId ? '' : undefined}>
          {editingId === c.id ? (
            <form className="min-w-0 flex-1 p-1" onSubmit={(event) => { event.preventDefault(); saveTitle(c.id); }}>
              <input className="input w-full" value={editTitle} autoFocus aria-label="Chat title" maxLength={60}
                onChange={(event) => setEditTitle(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setEditingId(null); } }} />
              <div className="flex gap-1 mt-1">
                <button className="btn" type="submit">Save</button>
                <button className="btn" type="button" onClick={() => setEditingId(null)}>Cancel</button>
              </div>
            </form>
          ) : (
            <button disabled={busy} onClick={() => switchChat(c.id)} aria-current={c.id === store.activeId ? 'true' : undefined}>
              <span className="flex items-center gap-2 text-sm">
                {c.pinned && <Pin size={13} className="shrink-0 text-muted" aria-hidden="true" />}
                <span className="truncate">{c.title}</span>
              </span>
            </button>
          )}
          <button className="ai-icon" disabled={busy} aria-label={`Options for ${c.title}`} aria-expanded={chatMenuId === c.id}
            onClick={() => { setChatMenuId(chatMenuId === c.id ? null : c.id); setConfirmDel(null); }}><MoreHorizontal size={18} /></button>
        </div>
        {chatMenuId === c.id && <div className="flex flex-wrap gap-1 px-2 pb-2">
          <button className="btn" onClick={() => { setEditingId(c.id); setEditTitle(c.title); setChatMenuId(null); }}>Rename</button>
          <button className="btn" onClick={() => togglePin(c.id)}>{c.pinned ? 'Unpin' : 'Pin'}</button>
          <button className="btn text-danger" onClick={() => deleteChat(c.id)}>{confirmDel === c.id ? 'Confirm delete' : 'Delete'}</button>
        </div>}
      </div>)}
    </section>;
  };

  const drawerEl = <ChatSidebar open={listOpen} onClose={closeSidebar}>
    <button className="btn btn-primary w-full min-h-11 mb-2" onClick={startNewChat} disabled={busy}><Plus size={17} /> New chat</button>
    <label className="relative block">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
      <input type="search" className="input w-full !pl-9" placeholder="Search chats…" aria-label="Search chats" value={query} onChange={(e) => setQuery(e.target.value)} />
    </label>
    <div className="ai-sidebar-list">
      {busy && <p className="px-2 py-1 text-xs text-muted">Wait for the current reply or stop it before switching chats.</p>}
      {chatGroup('Pinned', true)}
      {chatGroup('Recent chats', false)}
      {visibleChats.length === 0 && <p className="p-3 text-sm text-muted">No matching chats.</p>}
    </div>
    <details className="ai-sidebar-options" open>
      <summary className="text-sm font-medium">Chat options</summary>
      <button className="ai-sidebar-toggle rounded-lg" onClick={toggleResearch} aria-pressed={prefs.researchMode}><span className="flex items-center gap-2"><Globe size={16} /> Web research</span><span className="text-xs text-muted">{prefs.researchMode ? 'On' : 'Off'}</span></button>
      <button className="ai-sidebar-toggle rounded-lg" onClick={toggleReadAloud} aria-pressed={prefs.readAloud}><span className="flex items-center gap-2"><Volume2 size={16} /> Read aloud</span><span className="text-xs text-muted">{prefs.readAloud ? 'On' : 'Off'}</span></button>
      <Link to="/settings" onClick={closeSidebar} className="ai-sidebar-toggle rounded-lg">AI control <span className="text-xs text-muted">{prefs.controlEnabled ? 'On' : 'Off'}</span></Link>
      <p className="px-2 py-2 text-xs text-muted break-words">Day {selectedDay} of 84 · {atts.length ? GROQ_VISION_MODEL : GROQ_MODEL}</p>
    </details>
  </ChatSidebar>;

  return (
    <div className="ai-page">
      <header className="ai-head">
        <button className="ai-icon" onClick={() => setListOpen(true)} aria-label="Open chats" aria-haspopup="dialog" aria-expanded={listOpen}><Menu size={22} /></button>
        <h1 className="min-w-0 flex-1 truncate font-display text-base font-semibold">{isHome ? ASSISTANT_NAME : chat.title}</h1>
      </header>

      <div className="ai-transcript">
      <div className="ai-scroll" ref={scrollRef} onScroll={onScroll} aria-label="Conversation">
        {isHome && (
          <div className="ai-empty">
            <FlameLogo className="w-12 h-12 mx-auto" />
            <h2 className="font-display text-[22px] font-semibold mt-4">How can I help with your sprint?</h2>
            <p className="text-sm text-muted mt-2">Ask about your tasks, guides, or progress.</p>
            {!hasKey && <p className="text-sm text-amber mt-4">Add your Groq key in <Link to="/settings" className="underline">Settings → Groq AI</Link> to start chatting.</p>}
          </div>
        )}

        {chat.messages.map((m, i) => {
          const pending = m.planId ? plansById.get(m.planId) : undefined;
          return <div key={m.id} className={m.role === 'user' ? 'ai-row-user' : 'ai-row-ai'}>
            {m.role === 'user' ? (
              <div className="flex flex-col items-end w-full">
                <UserChatMessage message={m} time={hhmm(m.ts)} onEdit={() => editMsg(m)} busy={busy} />
                {!busy && i === chat.messages.length - 1 && <button className="btn" onClick={regenerate}>Retry reply</button>}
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
                {pending ? (
                  <div className="card mt-3 whitespace-pre-wrap">
                    <strong>{pending.summary}</strong>
                    <ul className="list-disc pl-5 mt-1 space-y-1">{pending.steps.map((step, j) => <li key={j}>{step}</li>)}</ul>
                    <div className="flex gap-2 mt-3">
                      <button className="btn btn-primary min-h-10" disabled={busy} onClick={() => void approvePlan(m.id, pending.id)}>Approve</button>
                      <button className="btn min-h-10" disabled={busy} onClick={() => cancelPlan(m.id, pending.id)}>Cancel</button>
                    </div>
                  </div>
                ) : m.planId ? <p className="text-sm text-muted mt-2">This approval is no longer available. Ask again to review the exact change.</p> : null}
                {m.text && <ArtifactCards text={m.text} onOpen={setArtifact} />}
                <div className="ai-meta">
                  {hhmm(m.ts)}
                  {m.text && <button onClick={() => copyMsg(m)} aria-label="Copy reply" title="Copy reply"><Copy size={13} /></button>}
                  {!m.planId && !m.chips?.length && i === chat.messages.length - 1 && chat.messages[i - 1]?.role === 'user' && (
                    <button onClick={regenerate} disabled={busy} aria-label="Regenerate reply" title="Regenerate reply"><RefreshCw size={13} /></button>
                  )}
                </div>
              </div>
            )}
          </div>;
        })}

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

      </div>
        {!atBottom && (
          <button className="ai-jump" onClick={() => { atBottomRef.current = true; setAtBottom(true); scrollToEnd(); }} aria-label="Jump to latest" title="Jump to latest">
            <ArrowDown size={18} />
          </button>
        )}
      </div>

      {composerEl}

      {drawerEl}

      {artifact && <ArtifactView artifact={artifact} onClose={() => setArtifact(null)} />}
    </div>
  );
}
