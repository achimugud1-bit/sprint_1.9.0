import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Copy, FolderOpen, Globe, Menu, Mic, MicOff, MoreHorizontal, Paperclip, Pin, Plus, RefreshCw, Search, Square, Volume2, X, FileText } from 'lucide-react';
import { useStore } from '../store/useStore';
import { buildSystemPrompt, CLASSIFIER_PROMPT } from '../lib/aiPrompt';
import {
  BROWSER_SEARCH_TOOL, GROQ_VISION_MODEL, GroqError, groqChat, groqStream, isGroqAuthError, modelForGroq, toolsForGroq,
  type ChatMsg,
} from '../lib/groq';
import { parseApproval, parseMode, type ChatMode } from '../lib/artifacts';
import { addPlan, loadPlans, takePlan, type PendingPlan } from '../lib/plans';
import { speak, stopSpeaking } from '../lib/speech';
import { APP_TOOLS, BROWSER_ACTION_TOOLS, BROWSER_READ_TOOLS, READ_TOOLS, executeTool, prepareApproval, requiresApproval } from '../lib/aiTools';
import { loadAiPrefs, saveAiPrefs, type AiPrefs } from '../lib/aiPrefs';
import {
  activeChat, buildChatContext, classifierInput, deriveTitle, emitAiChatsChanged, filterChats, formatErrorReply, hasChatContent,
  historyBeforeDraft, isGroqAuthErrorText, isGroqImage, loadAiStore, MAX_CHAT_IMAGES, MAX_CHATS, MAX_MSGS, msgId, newChat, onAiChatsChanged,
  retrySource, sameTranscript, saveAiStore, sortChats, splitErrorReply, updateChatTranscript, type AiMsg, type AiStore, type AiToolChip,
  type RetrySource,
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
import AiWorkspace from '../components/AiWorkspace';
import type { BrowserSession } from '../lib/browserService';
import { formatToolChip } from '../lib/browserErrors';

const MAX_ATTS = MAX_CHAT_IMAGES;

type LiveReply = { chatId: string; message: AiMsg; replaceId?: string; model: string; researchPaused: boolean };

/** Downscale images for Groq (20 MB / token limits). */
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not decode this image. Try JPEG, PNG, or WebP.'));
      img.onload = () => {
        const max = 1568;
        const original = String(reader.result);
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        if (scale === 1 && file.size < 900_000 && isGroqImage(original)) { resolve(original); return; }
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const context = canvas.getContext('2d');
          if (!context) throw new Error('No canvas context');
          context.drawImage(img, 0, 0, canvas.width, canvas.height);
          const converted = canvas.toDataURL('image/jpeg', 0.82);
          if (!isGroqImage(converted)) throw new Error('Unsupported image');
          resolve(converted);
        } catch { reject(new Error('Could not prepare this image. Try a smaller JPEG, PNG, or WebP.')); }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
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
  const [streamText, setStreamText] = useState('');
  const [status, setStatus] = useState('Thinking');
  const [liveReply, setLiveReply] = useState<LiveReply | null>(null);
  const [pacedReplyId, setPacedReplyId] = useState<string | null>(null);
  const [segment, setSegment] = useState(0);
  const [retryError, setRetryError] = useState<{ chatId: string; messageId?: string; text: string } | null>(null);
  const [searchSkippedIds, setSearchSkippedIds] = useState<Set<string>>(() => new Set());
  const pickingFiles = useRef(0);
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
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceFullView, setWorkspaceFullView] = useState(false);
  const [browserSession, setBrowserSession] = useState<BrowserSession | null>(null);
  const [chatColumnPercent, setChatColumnPercent] = useState(() => {
    const saved = Number(localStorage.getItem('sc.aiWorkspace.chatPercent'));
    return Number.isFinite(saved) && saved >= 25 && saved <= 55 ? saved : 35;
  });
  const workspaceDrag = useRef<{ x: number; percent: number; width: number } | null>(null);

  const setChatColumn = (percent: number) => {
    const value = Math.max(25, Math.min(55, percent));
    setChatColumnPercent(value);
    try { localStorage.setItem('sc.aiWorkspace.chatPercent', String(value)); } catch { /* keep the in-memory layout */ }
  };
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
    if (mountedRef.current) {
      storeRef.current = next;
      setStore(next);
    }
    const saved = saveAiStore(next);
    const changed = next.chats.find((x) => x.id === changedId);
    if (changed) void pushChat(changed).catch(() => {});
    if (!mountedRef.current && saved) emitAiChatsChanged();
    return saved;
  };

  const latestStore = () => mountedRef.current ? storeRef.current : loadAiStore();
  const saveTranscript = (chatId: string, expected: readonly AiMsg[], update: (messages: AiMsg[]) => AiMsg[]) => {
    const next = updateChatTranscript(latestStore(), chatId, expected, update);
    if (!next) return null;
    const saved = persist(next, chatId);
    return { saved, messages: next.chats.find((c) => c.id === chatId)!.messages };
  };

  const reportUnsavedReceipt = (receipt: AiToolChip) => {
    toast(`${receipt.ok ? 'App action result' : 'App action did not complete'}: ${receipt.label}. Receipt not saved in this chat.`);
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
      setPacedReplyId(null);
      if (micDesiredRef.current || micKeepRef.current || recRef.current) void stopMic(false);
      drafts.current.clear();
      setEditingMessageId(null);
      setInput('');
      setAtts([]);
      setDocs([]);
      setRetryError(null);
    }
    storeRef.current = next;
    setStore(next);
  }), []);

  useEffect(() => { setRetryError(null); }, [chat.id]);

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
  const send = async (retry?: RetrySource) => {
    if (abortRef.current || executingApproval.current) return;
    const text = input.trim();
    const active = activeChat(storeRef.current);
    if (active.id !== chat.id || !sameTranscript(active.messages, chat.messages)) {
      toast('This chat changed. Your draft was kept.');
      return;
    }
    const pending = useStore.getState();
    const hasAttachments = !!(atts.length || docs.length || pending.pendingImages.length || pending.pendingDocs.length || pickingFiles.current);
    const approval = !retry && !editingMessageId ? parseApproval(input, hasAttachments) : null;
    if (approval?.planId) {
      const message = active.messages.find((m) => m.planId === approval.planId);
      if (!message) { toast('No pending approval in this chat.'); return; }
      await approvePlan(message.id, approval.planId, true);
      return;
    }
    if (!retry && hasAttachments && parseApproval(input).approved) {
      toast('Remove draft attachments before typing an approval, or use the Approve button.');
      return;
    }
    if (!retry && !hasChatContent(text, atts.length, docs.length)) return;
    if (!localStorage.getItem('sc.groq.key')) {
      toast('Add your Groq key first: Settings → Groq AI');
      return;
    }
    if (!retry && editingMessageId && !active.messages.some((m) => m.id === editingMessageId)) {
      setEditingMessageId(null);
      toast('That message changed on another device. Your text is still in the draft.');
      return;
    }
    if (listening || micDesiredRef.current || micKeepRef.current || recRef.current) void stopMic(false);
    void stopSpeaking();
    setRetryError(null);

    const ac = new AbortController();
    abortRef.current = ac;
    const chatId = chat.id;
    const originalTarget = retry?.replaceId ? active.messages.find((m) => m.id === retry.replaceId) : undefined;
    const lastUser: AiMsg = retry ? retry.history[retry.history.length - 1] : {
      id: msgId(), role: 'user', text,
      images: atts.length ? [...atts] : undefined,
      docs: docs.length ? [...docs] : undefined,
      // When editing, an unavailable image is still part of the user's reference.
      hadImages: active.messages.find((m) => m.id === editingMessageId && !m.images?.length)?.hadImages,
      ts: Date.now(),
    };
    const history = retry?.history ?? [...historyBeforeDraft(active.messages, editingMessageId), lastUser].slice(-MAX_MSGS);
    const turnPrefs = loadAiPrefs();
    const conversation = buildChatContext(history);
    const model = modelForGroq(conversation);
    const draftReply: AiMsg = { id: retry?.replaceId ?? msgId(), role: 'assistant', text: '', ts: Date.now() };
    if (!retry) {
      const title = chat.title === 'New chat' ? deriveTitle(text || docs[0]?.name || 'Image') : chat.title;
      atBottomRef.current = true;
      setAtBottom(true);
      patchChat(chatId, (c) => ({ ...c, title, messages: history, updatedAt: Math.max(Date.now(), c.updatedAt + 1) }));
      setEditingMessageId(null);
      setInput('');
      setAtts([]);
      setDocs([]);
    }

    setBusy(true);
    setLiveReply({ chatId, message: draftReply, replaceId: retry?.replaceId, model, researchPaused: turnPrefs.researchMode && model === GROQ_VISION_MODEL });
    setPacedReplyId(draftReply.id);
    setSegment(0);
    setStreamText('');
    setStatus(turnPrefs.deepThinking && model !== GROQ_VISION_MODEL ? 'Thinking deeply' : 'Thinking');
    const chips: AiToolChip[] = retry?.keepChips ? [...retry.keepChips] : [];
    let proposed: string | undefined;
    let finalText = '';
    let partial = '';
    let aborted = false;
    let failed = false;
    let webSearchSkipped = false;
    let expected = retry ? active.messages : history;
    const matchesTurn = () => sameTranscript(latestStore().chats.find((c) => c.id === chatId)?.messages, expected);
    const checkTurn = () => {
      if (!mountedRef.current || storeRef.current.activeId !== chatId || !matchesTurn()) ac.abort();
      ac.signal.throwIfAborted();
    };
    const saveReply = (reply: AiMsg) => {
      const commit = saveTranscript(chatId, expected, (messages) => {
        const replaceId = retry?.replaceId ?? reply.id;
        return messages.some((m) => m.id === replaceId)
          ? messages.map((m) => m.id === replaceId ? reply : m)
          : [...messages, reply];
      });
      if (commit) expected = commit.messages;
      return commit;
    };
    const recordAction = (receipt: AiToolChip) => {
      chips.push(receipt);
      // A write that's already begun cannot safely be cancelled. Save what it actually did
      // before honoring Stop, even if the screen has since unmounted. Never overwrite a newer turn.
      const commit = saveReply({ ...draftReply, text: 'See the app action results.', chips: [...chips] });
      if (!commit?.saved) reportUnsavedReceipt(receipt);
    };

    try {
      let mode: ChatMode = 'answer';
      if (lastUser.text) {
        try {
          const raw = await groqChat([
            { role: 'system', content: CLASSIFIER_PROMPT },
            { role: 'user', content: classifierInput(history) },
          ], { json: true, temperature: 0, signal: ac.signal });
          mode = parseMode(raw, true) ?? 'answer';
        } catch (err) {
          ac.signal.throwIfAborted();
          if (isGroqAuthError(err)) throw err;
          if (err instanceof GroqError && err.kind === 'rate_limit' && (err.retryAfterSec === undefined || err.retryAfterSec > 4)) {
            throw err;
          }
          /* Unknown intent is read-only. */
        }
      }
      const canWrite = !retry?.readOnly && mode === 'action' && !retry && turnPrefs.controlEnabled && loadAiPrefs().controlEnabled;
      const browserEnabled = !Capacitor.isNativePlatform() && Boolean(browserSession);
      const tools = mode === 'chat' ? [] : toolsForGroq(conversation, [
        ...(turnPrefs.researchMode ? [BROWSER_SEARCH_TOOL] : []),
        ...READ_TOOLS,
        ...(browserEnabled ? BROWSER_READ_TOOLS : []),
        ...(canWrite ? [...APP_TOOLS, ...(browserEnabled ? BROWSER_ACTION_TOOLS : [])] : []),
      ]);
      const allowedCalls = new Set(tools.flatMap((tool) => tool.function ? [tool.function.name] : []));
      const readCalls = new Set([...READ_TOOLS, ...(browserEnabled ? BROWSER_READ_TOOLS : [])].map((tool) => tool.function?.name));
      const basePrompt = buildSystemPrompt({
        mode: !canWrite && mode === 'action' ? 'answer' : mode,
        writeToolsAvailable: canWrite,
        readToolsAvailable: [...readCalls].some((name) => name && allowedCalls.has(name)),
        webSearchAvailable: tools.some((tool) => tool.type === 'browser_search'),
        browserAvailable: browserEnabled,
        browserActionsAvailable: browserEnabled && canWrite,
      });
      const systemPrompt = retry?.keepChips?.length
        ? `${basePrompt}\nRecorded app actions already completed in this turn: ${retry.keepChips.map((c) => `${c.label} (${c.ok ? 'done' : 'not completed'})`).join('; ')}. Do not repeat them; finish answering the user in plain language.`
        : basePrompt;
      const apiMsgs: ChatMsg[] = [
        { role: 'system', content: systemPrompt },
        ...conversation,
      ];
      let completed = false;
      for (let round = 0; round < 6; round++) {
        checkTurn();
        const { text: response, toolCalls, webSearchSkipped: skippedSearch } = await groqStream(apiMsgs, {
          signal: ac.signal,
          tools,
          deepThinking: turnPrefs.deepThinking,
          onDelta: (value) => {
            checkTurn();
            partial = value;
            setStreamText(value);
          },
        });
        if (skippedSearch) webSearchSkipped = true;
        checkTurn();
        if (!toolCalls.length) { finalText = response; completed = true; break; }
        apiMsgs.push({ role: 'assistant', content: response, tool_calls: toolCalls });
        for (const tc of toolCalls) {
          checkTurn();
          const name = tc.function.name;
          const write = !readCalls.has(name);
          let args: Record<string, unknown> | undefined;
          try {
            const value: unknown = JSON.parse(tc.function.arguments);
            if (value && typeof value === 'object' && !Array.isArray(value)) args = value as Record<string, unknown>;
          } catch { /* Invalid arguments are never executed. */ }
          if (!args || !allowedCalls.has(name) || (write && !canWrite)) {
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
          setStatus(write ? 'Working on it' : 'Checking your app');
          const result = await executeTool(name, args, {
            images: lastUser.images,
            controlEnabled: canWrite && loadAiPrefs().controlEnabled,
          });
          if (write || (!result.ok && name.startsWith('browser_'))) recordAction({ label: result.label, ok: result.ok, detail: result.detail });
          checkTurn();
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: result.ok, result: result.detail }) });
        }
        if (proposed || failed) break;
        partial = '';
        setStreamText('');
        setSegment(round + 1);
        setStatus('Thinking');
      }
      if (!completed && !proposed && !failed) {
        failed = true;
        finalText = 'I reached the limit for checking the app. Try a more specific request.';
      }
    } catch (e) {
      aborted = ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError') || (e instanceof Error && e.name === 'AbortError');
      failed = !aborted;
      if (aborted) finalText = chips.length ? 'Reply stopped. See the recorded app action results.' : partial ? `${partial} (stopped)` : '';
      else finalText = formatErrorReply(e instanceof Error ? e.message : String(e), partial);
    }

    try {
      if (!mountedRef.current || storeRef.current.activeId !== chatId || !matchesTurn()) {
        if (proposed) takePlan(proposed, chatId);
        if (mountedRef.current) toast('This chat changed elsewhere. The unfinished reply was not saved.');
        return;
      }
      if (!finalText.trim() && !chips.length && !aborted) {
        failed = true;
        finalText = 'Groq returned an empty reply. Try again.';
      }
      if (failed || aborted || proposed) setPacedReplyId(null);
      if (retry && aborted) {
        toast(retry.replaceId ? 'Stopped. The original reply was kept.' : 'Reply stopped.');
        return;
      }
      if (retry && failed && !aborted && retry.replaceId && !originalTarget?.error) {
        const { cause } = splitErrorReply(finalText);
        setRetryError({ chatId, messageId: retry.replaceId, text: cause });
        toast(`Could not retry: ${cause}. The original reply was kept.`);
        return;
      }

      if (finalText || chips.length) {
        const assistant: AiMsg = {
          ...draftReply, text: finalText, ts: Date.now(), chips: chips.length ? [...chips] : undefined,
          planId: proposed, error: failed || aborted,
        };
        const commit = saveReply(assistant);
        if (!commit?.saved) toast('This reply could not be saved on this device.');
        if (webSearchSkipped && !assistant.error && mountedRef.current) {
          setSearchSkippedIds((prev) => new Set(prev).add(assistant.id));
        }
        if (loadAiPrefs().readAloud && assistant.text && !assistant.error && assistant.text !== lastSpokenRef.current) {
          lastSpokenRef.current = assistant.text;
          void speak(assistant.text).then((ok) => { if (!ok && mountedRef.current) toast('Read aloud is not available on this device'); });
        }
      }
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      if (mountedRef.current) {
        setBusy(false);
        setLiveReply(null);
        setStreamText('');
      }
    }
  };

  const stop = () => {
    if (!abortRef.current) return;
    setStatus('Stopping');
    abortRef.current.abort();
  };

  const resolvePlan = (chatId: string, expected: AiMsg[], messageId: string, result: AiToolChip, text: string) => {
    const commit = saveTranscript(chatId, expected, (messages) => messages.map((m) => m.id === messageId
      ? { ...m, text, planId: undefined, chips: [...(m.chips ?? []), result] }
      : m));
    if (!commit?.saved) reportUnsavedReceipt(result);
  };

  const approvePlan = async (messageId: string, planId: string, typed = false) => {
    if (abortRef.current || executingApproval.current) return;
    const active = activeChat(storeRef.current);
    if (active.id !== chat.id || !sameTranscript(active.messages, chat.messages)
      || !active.messages.some((m) => m.id === messageId && m.planId === planId)) {
      toast('The pending approval changed. Nothing was applied.');
      return;
    }
    if (!loadAiPrefs().controlEnabled) { toast('AI control is off. Nothing was changed.'); return; }
    const plan = takePlan(planId, active.id);
    if (!plan?.operation) {
      toast('This approval is no longer available. Ask again to review the exact change.');
      return;
    }
    executingApproval.current = true;
    if (typed) setInput('');
    setBusy(true);
    try {
      const result = await executeTool(plan.operation.name, plan.operation.args, { approval: plan, controlEnabled: true });
      resolvePlan(active.id, active.messages, messageId, result, result.ok ? 'The approved change was applied.' : 'The proposed change was not applied.');
    } catch {
      toast('Could not finish applying that change. Check the app before trying again.');
    } finally {
      executingApproval.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const cancelPlan = (messageId: string, planId: string) => {
    if (abortRef.current || executingApproval.current) return;
    const active = activeChat(storeRef.current);
    if (active.id !== chat.id || !sameTranscript(active.messages, chat.messages)
      || !active.messages.some((m) => m.id === messageId && m.planId === planId) || !takePlan(planId, active.id)) {
      toast('This approval is no longer available.');
      return;
    }
    resolvePlan(active.id, active.messages, messageId, { label: 'Cancelled', ok: true }, 'The proposed change was not applied.');
  };

  const regenerate = () => {
    const retry = retrySource(chat.messages);
    if (!retry) return;
    const source = retry.history[retry.history.length - 1];
    if (source.hadImages && !source.images?.some(isGroqImage)) {
      toast('The original image is not saved. Attach it again and send a new message.');
      return;
    }
    void send(retry);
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
    pickingFiles.current++;
    try {
      const urls = await Promise.all(imgs.slice(0, MAX_ATTS - atts.length).map(fileToDataUrl));
      if (!mountedRef.current) return;
      if (storeRef.current.activeId !== targetId) { toast('Chat changed. Select the images again in the original chat.'); return; }
      setAtts((a) => [...a, ...urls].slice(0, MAX_ATTS));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not read image');
    } finally {
      pickingFiles.current--;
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
    pickingFiles.current++;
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
    } finally {
      pickingFiles.current--;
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
    setPacedReplyId(null);
    if (listening || micDesiredRef.current || micKeepRef.current || recRef.current) void stopMic(false);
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
    persist({ chats: [c, ...storeRef.current.chats].slice(0, MAX_CHATS), activeId: c.id }, c.id);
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
  type NativeHandle = { remove: () => Promise<unknown> };
  const nativeHandles = useRef<NativeHandle[]>([]);
  const micDesiredRef = useRef(false); // also true while awaiting permission
  const micStartingRef = useRef(false);
  const micBaseRef = useRef('');
  const micHeardRef = useRef(false);
  const micRestartsRef = useRef(0);
  const micSessionRef = useRef(0);
  const micKeepRef = useRef(false);
  const micPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const micIsCurrent = (session: number) => mountedRef.current && session === micSessionRef.current;
  const micIsLive = (session: number) => micIsCurrent(session) && micDesiredRef.current;
  const removeNativeHandle = async (handle: NativeHandle) => {
    try { await handle.remove(); } catch { /* removed */ }
  };
  const detachNativeListeners = () => {
    const handles = nativeHandles.current;
    nativeHandles.current = [];
    return Promise.all(handles.map(removeNativeHandle));
  };
  const clearMicPoll = () => {
    if (micPollRef.current) { clearInterval(micPollRef.current); micPollRef.current = null; }
  };

  const stopMic = async (keepLastWords = true) => {
    // Invalidate every pending start/restart immediately. Suppress old callbacks after chat changes.
    const session = keepLastWords ? micSessionRef.current : ++micSessionRef.current;
    micKeepRef.current = keepLastWords;
    micDesiredRef.current = false;
    clearMicPoll();
    if (mountedRef.current) setListening(false);
    if (Capacitor.isNativePlatform()) {
      const listeners = keepLastWords ? undefined : detachNativeListeners();
      try { await SpeechRecognition.stop(); } catch { /* already stopped */ }
      await listeners;
      if (keepLastWords) {
        await new Promise((r) => setTimeout(r, 700));
        if (session !== micSessionRef.current) return;
        micKeepRef.current = false;
        await detachNativeListeners();
      }
    } else {
      const rec = recRef.current;
      if (!keepLastWords) recRef.current = null;
      try { rec?.stop(); } catch { /* already stopped */ }
      micKeepRef.current = false;
    }
  };

  const startMicPoll = (session: number) => {
    clearMicPoll();
    micPollRef.current = setInterval(() => {
      if (!micIsLive(session) || micStartingRef.current) return;
      void (async () => {
        try {
          const st = await SpeechRecognition.isListening();
          if (micIsLive(session) && !st.listening) await startNativeMic(session, true);
        } catch { /* retry next tick */ }
      })();
    }, 1100);
  };

  // Android stops automatically after a pause. The poll handles silent errors too.
  const startNativeMic = async (session: number, restart = false) => {
    if (!micIsLive(session) || micStartingRef.current) return;
    if (restart && !micHeardRef.current && ++micRestartsRef.current > 3) {
      void stopMic(false);
      toast('Did not hear anything — tap the mic and try again');
      return;
    }
    micStartingRef.current = true;
    try {
      if (restart) {
        await new Promise((r) => setTimeout(r, 700));
      } else {
        try {
          const st = await SpeechRecognition.isListening();
          if (micIsLive(session) && st.listening) {
            await SpeechRecognition.stop();
            await new Promise((r) => setTimeout(r, 400));
          }
        } catch { /* stale native recognizer */ }
      }
      if (!micIsLive(session)) return;
      await detachNativeListeners();
      if (!micIsLive(session)) return;
      micBaseRef.current = inputRef.current ? `${inputRef.current} ` : '';
      micHeardRef.current = false;
      const partialHandle = await SpeechRecognition.addListener('partialResults', (data) => {
        const txt = data?.matches?.[0];
        if (txt && micIsCurrent(session) && (micDesiredRef.current || micKeepRef.current)) {
          micHeardRef.current = true;
          micRestartsRef.current = 0;
          setInput(micBaseRef.current + txt);
          setTimeout(grow, 0);
        }
      });
      if (!micIsLive(session)) { await removeNativeHandle(partialHandle); return; }
      nativeHandles.current.push(partialHandle);
      const stateHandle = await SpeechRecognition.addListener('listeningState', (data) => {
        if (data?.status === 'stopped' && micIsLive(session)) void startNativeMic(session, true);
      });
      if (!micIsLive(session)) {
        await removeNativeHandle(stateHandle);
        await detachNativeListeners();
        return;
      }
      nativeHandles.current.push(stateHandle);
      const opts = { language: 'en-US', maxResults: 5, prompt: 'Speak now', partialResults: true, popup: false };
      try {
        await SpeechRecognition.start(opts);
      } catch {
        if (!micIsLive(session)) return;
        try { await SpeechRecognition.stop(); } catch { /* already stopped */ }
        await new Promise((r) => setTimeout(r, 600));
        if (!micIsLive(session)) return;
        await SpeechRecognition.start(opts);
      }
      if (!micIsLive(session)) {
        // The bridge call may have become active after our original Stop returned.
        try { await SpeechRecognition.stop(); } catch { /* already stopped */ }
        await detachNativeListeners();
        return;
      }
      startMicPoll(session);
      setListening(true);
    } catch (e) {
      if (!micIsLive(session)) return;
      void stopMic(false);
      toast(`Mic: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      micStartingRef.current = false;
    }
  };

  useEffect(() => {
    const onHide = () => {
      if (!document.hidden) return;
      if (micDesiredRef.current || micKeepRef.current || recRef.current) void stopMic(false);
      void stopSpeaking();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  useEffect(() => () => {
    void stopSpeaking();
    if (micDesiredRef.current || micKeepRef.current || nativeHandles.current.length || recRef.current) void stopMic(false);
  }, []);

  const mic = async () => {
    if (listening || micDesiredRef.current) {
      await stopMic();
      return;
    }
    if (micStartingRef.current) return;
    const session = ++micSessionRef.current;
    micDesiredRef.current = true;
    micKeepRef.current = false;
    micRestartsRef.current = 0;
    await stopSpeaking(); // otherwise the mic hears the reply
    if (!micIsLive(session)) return;

    // ── APK: native recognizer (WebView has no webkitSpeechRecognition) ──
    if (Capacitor.isNativePlatform()) {
      try {
        let perm = await SpeechRecognition.checkPermissions();
        if (!micIsLive(session)) return;
        if (perm.speechRecognition !== 'granted') {
          perm = await SpeechRecognition.requestPermissions();
          if (!micIsLive(session)) return;
        }
        if (perm.speechRecognition !== 'granted') {
          micDesiredRef.current = false;
          toast('Microphone permission denied — allow it for Sprint Command in Android settings');
          return;
        }
        await startNativeMic(session);
      } catch (e) {
        if (!micIsLive(session)) return;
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
      micDesiredRef.current = false;
      toast("Voice input isn't supported in this browser — try Chrome or Brave on desktop");
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      const base = inputRef.current ? `${inputRef.current} ` : '';
      rec.onresult = (e) => {
        if (!micIsCurrent(session) || recRef.current !== rec) return;
        let txt = '';
        for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
        setInput(base + txt);
        setTimeout(grow, 0);
      };
      const ended = () => {
        if (!micIsCurrent(session) || recRef.current !== rec) return false;
        recRef.current = null;
        micDesiredRef.current = false;
        setListening(false);
        return true;
      };
      rec.onend = ended;
      rec.onerror = (ev) => { if (ended()) toast(`Mic: ${ev.error}`); };
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      recRef.current = null;
      micDesiredRef.current = false;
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
  const currentReply = liveReply?.chatId === chat.id ? liveReply : null;
  const isHome = chat.messages.length === 0 && !currentReply;
  const hasDraft = hasChatContent(input, atts.length, docs.length) || !!editingMessageId;
  const draftModel = useMemo(() => {
    const retry = !hasDraft && retrySource(chat.messages);
    const prefix = retry ? retry.history : historyBeforeDraft(chat.messages, editingMessageId);
    const history: AiMsg[] = hasDraft
      ? [...prefix, { id: 'draft', role: 'user', text: '', images: atts, ts: 0 }]
      : [...prefix];
    return modelForGroq(buildChatContext(history));
  }, [atts, chat.messages, editingMessageId, hasDraft]);
  const outgoingModel = currentReply?.model ?? draftModel;
  const researchPaused = currentReply?.researchPaused ?? (prefs.researchMode && outgoingModel === GROQ_VISION_MODEL);
  const messages = currentReply && !chat.messages.some((m) => m.id === currentReply.message.id)
    ? currentReply.replaceId
      ? chat.messages.map((m) => m.id === currentReply.replaceId ? currentReply.message : m)
      : [...chat.messages, currentReply.message]
    : chat.messages;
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
            <button className="ai-send" disabled={!liveReply} onClick={stop} aria-label={!liveReply ? 'Applying approved change' : 'Stop reply'}><Square size={13} /></button>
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
      <button className="ai-sidebar-toggle rounded-lg" onClick={() => setPrefs({ ...prefs, deepThinking: !prefs.deepThinking })} aria-pressed={prefs.deepThinking}><span>Deep thinking</span><span className="text-xs text-muted">{prefs.deepThinking ? 'On' : 'Off'}</span></button>
      {outgoingModel === GROQ_VISION_MODEL && prefs.deepThinking && <p className="px-2 py-1 text-xs text-muted">Image replies use balanced thinking.</p>}
      {researchPaused && <p className="px-2 py-1 text-xs text-muted">Web research is paused for replies that use images. Use a text-only chat to search.</p>}
      <p className="px-2 py-2 text-xs text-muted break-words">Day {selectedDay} of 84 · {outgoingModel}</p>
    </details>
  </ChatSidebar>;

  return (
    <div className={`ai-page${workspaceOpen ? ' ai-workspace-open' : ''}${workspaceFullView ? ' ai-browser-full' : ''}`}
      style={{ '--ai-chat-width': `${chatColumnPercent}%` } as CSSProperties}>
      <header className="ai-head">
        <button className="ai-icon" onClick={() => setListOpen(true)} aria-label="Open chats" aria-haspopup="dialog" aria-expanded={listOpen}><Menu size={22} /></button>
        <h1 className="min-w-0 flex-1 truncate font-display text-base font-semibold">{isHome ? ASSISTANT_NAME : chat.title}</h1>
        {!Capacitor.isNativePlatform() && <button className="ai-icon" onClick={() => setWorkspaceOpen((open) => !open)} aria-label={workspaceOpen ? 'Return to chat' : 'Open AI workspace'} aria-pressed={workspaceOpen} title={workspaceOpen ? 'Return to chat' : 'AI workspace'}><FolderOpen size={19} /></button>}
      </header>

      <div className="ai-chat-stack">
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

        {messages.map((m, i) => {
          const isStreaming = currentReply?.message.id === m.id;
          const pending = m.planId ? plansById.get(m.planId) : undefined;
          const isLastMessage = i === chat.messages.length - 1;
          const errorParts = m.role === 'assistant' && m.error ? splitErrorReply(m.text) : null;
          const canRetryThisError = !busy && !isStreaming && Boolean(m.error && isLastMessage && retrySource(chat.messages)?.replaceId === m.id);
          const showAuthLink = Boolean(errorParts && isGroqAuthErrorText(errorParts.cause));
          const showRetryNotice = Boolean(retryError && retryError.chatId === chat.id && retryError.messageId === m.id && !busy);
          return <div key={m.id} className={m.role === 'user' ? 'ai-row-user' : 'ai-row-ai'}>
            {m.role === 'user' ? (
              <div className="flex flex-col items-end w-full">
                <UserChatMessage message={m} time={hhmm(m.ts)} onEdit={() => editMsg(m)} busy={busy} />
                {!busy && isLastMessage && <button className="btn" onClick={regenerate}>Retry reply</button>}
              </div>
            ) : (
              <div className="ai-assistant">
                <div className="ai-name">{ASSISTANT_NAME}</div>
                {m.chips && m.chips.length > 0 && (
                  <div className="ai-chip-list">
                    {m.chips.map((c, j) => {
                      const formatted = formatToolChip(c);
                      return (
                        <div
                          key={j}
                          className={`ai-chiprow ${formatted.ok ? 'ok' : 'bad'}`}
                          title={formatted.detail}
                        >
                          <span className="ai-chip-badge" aria-hidden="true">{formatted.ok ? '✓' : '!'}</span>
                          <span className="ai-chip-body">
                            <span className="ai-chip-label">{formatted.label}</span>
                            {!formatted.ok && formatted.hint && <span className="ai-chip-hint">{formatted.hint}</span>}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
                {isStreaming || pacedReplyId === m.id ? (
                  <StreamingReply
                    text={isStreaming ? streamText : m.text}
                    status={isStreaming ? status : undefined}
                    segment={segment}
                    onGrow={() => { if (atBottomRef.current) scrollToEnd(); }}
                  />
                ) : errorParts ? (
                  <>
                    {errorParts.partial && <RenderMd text={errorParts.partial} />}
                    <div className="ai-error-box" role="alert">
                      <p className="ai-error-text">{errorParts.cause}</p>
                      {(canRetryThisError || showAuthLink) && (
                        <div className="ai-error-actions">
                          {canRetryThisError && (
                            <button className="btn btn-primary min-h-9" disabled={busy} onClick={regenerate}>
                              {m.chips?.length ? 'Retry reply (read-only)' : 'Retry reply'}
                            </button>
                          )}
                          {showAuthLink && (
                            <Link to="/settings" className="btn min-h-9">Settings → Groq AI</Link>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                ) : m.text && <RenderMd text={m.text} />}
                {!isStreaming && !m.error && searchSkippedIds.has(m.id) && (
                  <p className="ai-search-notice">Web search failed on Groq, so this reply continued without searching the web.</p>
                )}
                {showRetryNotice && retryError && (
                  <div className="ai-retry-notice" role="alert">
                    <p>Could not retry: {retryError.text} Your previous reply was kept.</p>
                    {isGroqAuthErrorText(retryError.text) && (
                      <div className="ai-error-actions">
                        <Link to="/settings" className="btn min-h-9">Settings → Groq AI</Link>
                      </div>
                    )}
                  </div>
                )}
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
                {!isStreaming && m.text && !m.error && <ArtifactCards text={m.text} onOpen={setArtifact} />}
                {!isStreaming && <div className="ai-meta">
                  {hhmm(m.ts)}
                  {m.text && <button onClick={() => copyMsg(m)} aria-label="Copy reply" title="Copy reply"><Copy size={13} /></button>}
                  {!m.planId && !m.error && !m.chips?.length && isLastMessage && chat.messages[i - 1]?.role === 'user' && (
                    <button onClick={regenerate} disabled={busy} aria-label="Regenerate reply" title="Regenerate reply"><RefreshCw size={13} /></button>
                  )}
                </div>}
              </div>
            )}
          </div>;
        })}


      </div>
        {!atBottom && (
          <button className="ai-jump" onClick={() => { atBottomRef.current = true; setAtBottom(true); scrollToEnd(); }} aria-label="Jump to latest" title="Jump to latest">
            <ArrowDown size={18} />
          </button>
        )}
      </div>

      {composerEl}
      </div>

      {workspaceOpen && !Capacitor.isNativePlatform() && <div
        className="ai-resize-divider ai-chat-resize"
        role="separator" aria-label="Resize chat and workspace" aria-orientation="vertical"
        aria-valuemin={25} aria-valuemax={55} aria-valuenow={Math.round(chatColumnPercent)}
        aria-valuetext={`${Math.round(chatColumnPercent)} percent for chat`} tabIndex={0}
        onPointerDown={(event) => {
          const width = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
          workspaceDrag.current = { x: event.clientX, percent: chatColumnPercent, width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const drag = workspaceDrag.current;
          if (drag && drag.width) setChatColumn(drag.percent + (event.clientX - drag.x) / drag.width * 100);
        }}
        onPointerUp={() => { workspaceDrag.current = null; }}
        onPointerCancel={() => { workspaceDrag.current = null; }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setChatColumn(chatColumnPercent + (event.key === 'ArrowLeft' ? -5 : 5));
        }}
      />}

      {workspaceOpen && !Capacitor.isNativePlatform() && <AiWorkspace session={browserSession} onSession={setBrowserSession}
        fullView={workspaceFullView} onToggleFullView={() => setWorkspaceFullView((value) => !value)}
        onAttach={(file) => pickFiles([file])} onClose={() => { setWorkspaceOpen(false); setWorkspaceFullView(false); }} />}

      {drawerEl}

      {artifact && <ArtifactView artifact={artifact} onClose={() => setArtifact(null)} />}
    </div>
  );
}
