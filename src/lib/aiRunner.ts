/**
 * App-level runner for Thiã replies. A run lives outside the Ask AI screen, so
 * navigating to other screens, switching chats, or switching browser tabs does not
 * stop it. Only one run can drive the hosted browser at a time; other chats still
 * answer normally.
 */
import { useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import { useStore } from '../store/useStore';
import { buildSystemPrompt, CLASSIFIER_PROMPT, type WriteBlock } from './aiPrompt';
import {
  BROWSER_SEARCH_TOOL, GROQ_VISION_MODEL, GroqError, groqChat, groqStream, isGroqAuthError, modelForGroq, toolsForGroq, type ChatMsg, type WebSearchSkipReason,
} from './groq';
import { fitImageBudget, imageLimitFor } from './imageBudget';
import type { ChatMode } from './artifacts';
import { readRequest, type RequestAnalysis } from './requestAnalysis';
import {
  hasForgetIntent, hasRememberIntent, isPrivacyRequest, MEMORY_TOOLS, MEMORY_TOOL_NAMES, MemoryError, memoryPromptBlock,
  readStore, recall, recordResearch, recordTaskState, runMemoryTool, TASK_STATE_FROM_PLAN, writeStore, type MemoryStore,
} from './memory';
import { resolveMemoryScope } from './memoryService';
import {
  applyStepUpdate, buildProposal, evidenceSince, planContextBlock, planningInstructions, PLAN_APPROVED_TEXT,
  PROPOSE_PLAN_TOOL, shouldStopForFailures, UPDATE_PLAN_STEP_TOOL, activePlanFrom, chatEvidence,
  type ProposalInput, type StepUpdate, type TaskPlan,
} from './taskPlan';
import { addPlan, takePlan } from './plans';
import { speak } from './speech';
import { APP_TOOLS, BROWSER_ACTION_TOOLS, BROWSER_PLAN_TOOLS, BROWSER_READ_TOOLS, READ_TOOLS, executeTool, explainGuideDeleteRefusal, prepareApproval, requiresApproval } from './aiTools';
import { BrowserProgress, LEDGER_DETAIL_PREFIX, canResumeBrowser } from './browserProgress';
import { loadAiPrefs, saveAiPrefs } from './aiPrefs';
import {
  buildChatContext, classifierInput, emitAiChatsChanged, formatErrorReply, isBrowserFollowUpIntent, loadAiStore, msgId,
  saveAiStore, sameTranscript, splitErrorReply, updateChatTranscript, hasRecentBrowserContext,
  type AiMsg, type AiToolChip, type RetrySource,
} from './aiChat';
import { pushChat } from './aiSync';
import { activeBrowserSessionId, browserContextSnapshot, lastBrowserPageUrl, type BrowserContextSnapshot } from './browserService';
import { browserContextBlock } from './browserContext';
import { browserOrigin, isBrowserSiteTrusted } from './browserPreferences';
import { RESEARCH_TOOLS, RESEARCH_TOOL_NAMES, ResearchLedger, researchPromptBlock, researchUnavailableText, resolveCitations, runResearchTool, seedFromMessages, type ResearchSource, type ResearchStatus } from './research';
import { defaultResearchApi as researchApi } from './researchService';

const SCREENSHOT_NOTE = 'Screenshot of the hosted browser page.';

/** What the user sees when a requested web search did not run. Stated plainly, so a reply cannot hide it. */
/** Research that could not run for this reply, with the reason the service gave. */
function researchUnavailableChip(reason: Extract<ResearchStatus, { available: false }>['reason']): AiToolChip {
  return {
    label: 'Web research not used',
    ok: false,
    detail: `${researchUnavailableText(reason)} This reply answered without checking current sources.`,
  };
}

function webSearchSkipChip(reason: WebSearchSkipReason): AiToolChip {
  return {
    label: 'Web search not used',
    ok: false,
    detail: reason === 'model_images'
      ? 'Web search is not available when a reply includes an image, so this reply did not check current sources.'
      : 'The web search failed partway through, so this reply continued without it and does not include a fresh web check.',
  };
}

function imageLimitChip(omitted: number): AiToolChip {
  return {
    label: 'Image limit reached',
    ok: false,
    detail: `${omitted} earlier image${omitted === 1 ? '' : 's'} left out: the image model takes up to ${imageLimitFor(GROQ_VISION_MODEL)} images in one reply. The newest images were kept.`,
  };
}

export type RunStatus = 'running' | 'stopping';

export interface AiRun {
  chatId: string;
  chatTitle: string;
  status: RunStatus;
  /** Plain-language description of the current step. */
  step: string;
  browserSteps: number;
  maxSteps: number;
  /** This run currently holds the hosted browser. */
  browser: boolean;
  streamText: string;
  segment: number;
  message: AiMsg;
  replaceId?: string;
  model: string;
  researchPaused: boolean;
  startedAt: number;
  controller: AbortController;
  needsYou: boolean;
  /** A consequential browser control is waiting for the user's answer. */
  browserApproval?: { label: string; reason: string; kind: 'action' | 'control' } | null;
}

export type BrowserChoice = 'once' | 'always' | 'manual';
const browserAlwaysChats = new Set<string>();
const browserApprovalWaiters = new Map<string, (choice: BrowserChoice) => void>();

/** Called by the approval card. Resolves the paused browser step. */
export function answerBrowserApproval(chatId: string, choice: BrowserChoice): void {
  browserApprovalWaiters.get(chatId)?.(choice);
}

function askBrowserApproval(chatId: string, signal: AbortSignal, label: string, reason: string, kind: 'action' | 'control' = 'action'): Promise<BrowserChoice> {
  // A Stop pressed before this question must not leave the run waiting: an abort event that already fired never comes again.
  if (signal.aborted) return Promise.resolve('manual');
  return new Promise((resolve) => {
    const onAbort = () => finish('manual');
    const finish = (choice: BrowserChoice) => {
      if (browserApprovalWaiters.get(chatId) === finish) browserApprovalWaiters.delete(chatId);
      signal.removeEventListener('abort', onAbort);
      patch(chatId, { browserApproval: null });
      resolve(choice);
    };
    browserApprovalWaiters.set(chatId, finish);
    signal.addEventListener('abort', onAbort, { once: true });
    patch(chatId, { browserApproval: { label, reason, kind } });
    // The question shows only in its own chat. If that chat is not on screen, say so, so the run is not left waiting unnoticed.
    if (!isViewing(chatId)) {
      const title = loadAiStore().chats.find((c) => c.id === chatId)?.title ?? 'a chat';
      useStore.getState().toast(`Thiã needs your answer in “${title}”.`, undefined, { label: 'Open', run: () => openAiChat(chatId) });
    }
  });
}

export interface RunOutcome {
  status: 'done' | 'failed' | 'stopped' | 'discarded' | 'needs-you';
  cause?: string;
  messageId?: string;
  webSearchSkipped?: boolean;
}

export interface StartRunInput {
  chatId: string;
  chatTitle: string;
  /** Conversation including the latest user message. */
  history: AiMsg[];
  retry?: RetrySource;
  images?: string[];
}

/** Ends a run with a plain reply (not an error) when the user chooses to leave AI control off. */
class ControlPaused extends Error {}

/** A reply that says DONE finishes the browser task. Anything else with no tool call is nudged to keep going. */
const DONE_MARK = /^\s*DONE\b[:.\s-]*/;
const MAX_NUDGES = 4;
/** Clicking a spot by pixel is only for when the user asks for a cursor, a right click, or a double click. */
const POINT_CLICK_REQUEST = /\b(?:right[- ]?click|double[- ]?click|cursor|click (?:at|on) (?:the )?(?:spot|point|position|coordinates?|here|there)|click here|click there)\b/i;
/** One browser task runs up to this many steps in a single reply; the session reopens automatically if it ends. */
const BROWSER_STEP_LIMIT = 70;
const BROWSER_BUSY_TEXT = 'Another chat is using the hosted browser right now. Tell the user to wait for that reply or stop it, or to open that chat.';
const NEEDS_YOU_LABEL = 'Needs your action in the live browser';

const runs = new Map<string, AiRun>();
let snapshot: AiRun[] = [];
const listeners = new Set<() => void>();
let browserOwner: string | null = null;
let viewingChatId: string | null = null;

function emit() {
  snapshot = [...runs.values()];
  listeners.forEach((listener) => listener());
}

export function subscribeRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getRunsSnapshot(): AiRun[] { return snapshot; }

/** React hook: live list of running Thiã replies. */
export function useAiRuns(): AiRun[] {
  return useSyncExternalStore(subscribeRuns, getRunsSnapshot, getRunsSnapshot);
}

export function getRun(chatId: string): AiRun | undefined { return runs.get(chatId); }
export function isChatRunning(chatId: string): boolean { return runs.has(chatId); }
export function browserOwnerChatId(): string | null { return browserOwner; }

/** The Ask AI screen reports which chat is on screen, so finished background runs can notify. */
export function setViewingChat(chatId: string | null): void { viewingChatId = chatId; }

function isViewing(chatId: string): boolean {
  return viewingChatId === chatId && typeof document !== 'undefined' && document.visibilityState !== 'hidden'
    && typeof location !== 'undefined' && location.hash.startsWith('#/ai');
}

/** Stop one chat's reply. The partial reply is saved as stopped. */
export function stopRun(chatId: string): void {
  const run = runs.get(chatId);
  if (!run) return;
  runs.set(chatId, { ...run, status: 'stopping', step: 'Stopping' });
  emit();
  run.controller.abort();
}

/** Open a chat from a background notice: make it active and show the Ask AI screen. */
export function openAiChat(chatId: string): void {
  const store = loadAiStore();
  if (store.chats.some((c) => c.id === chatId) && store.activeId !== chatId) {
    saveAiStore({ ...store, activeId: chatId });
    emitAiChatsChanged();
  }
  if (typeof window !== 'undefined') window.location.hash = '#/ai';
}

function patch(chatId: string, change: Partial<AiRun>) {
  const current = runs.get(chatId);
  if (!current) return;
  runs.set(chatId, { ...current, ...change });
  emit();
}

function commit(chatId: string, expected: readonly AiMsg[], update: (messages: AiMsg[]) => AiMsg[]) {
  const next = updateChatTranscript(loadAiStore(), chatId, expected, update);
  if (!next) return null;
  const saved = saveAiStore(next);
  const changed = next.chats.find((c) => c.id === chatId);
  if (changed) void pushChat(changed).catch(() => {});
  emitAiChatsChanged();
  return { saved, messages: changed?.messages ?? [] };
}

function describeStep(name: string, args: Record<string, unknown>): string {
  const text = typeof args.text === 'string' ? args.text.trim().slice(0, 60) : '';
  switch (name) {
    case 'browser_inspect': return 'Looking at the page';
    case 'browser_find_controls': return 'Looking for matching buttons';
    case 'browser_navigate': {
      try { return `Opening ${new URL(String(args.url)).hostname}`; } catch { return 'Opening a page'; }
    }
    case 'browser_click': return 'Clicking a control';
    case 'browser_click_text': return text ? `Clicking "${text}"` : 'Clicking a control';
    case 'browser_type': return 'Typing in a field';
    case 'browser_press_key': return `Pressing ${String(args.key ?? 'a key')}`;
    case 'browser_select_option': return 'Choosing an option';
    case 'browser_scroll': return `Scrolling ${String(args.direction ?? '')}`.trim();
    case 'browser_go_back': return 'Going back';
    case 'browser_dismiss_dialog': return 'Closing the open dialog';
    case 'browser_wait': return 'Waiting for the page';
    case 'read_app': case 'read_guide': return 'Checking your app';
    default: return 'Working on it';
  }
}

/** Start one reply run. Resolves when the run ends (done, failed, stopped, or discarded). */
export function startAiRun(input: StartRunInput): Promise<RunOutcome> {
  const { chatId } = input;
  if (runs.has(chatId)) return Promise.resolve({ status: 'failed', cause: 'This chat is already replying.' });
  const turnPrefs = loadAiPrefs();
  const conversation = buildChatContext(input.history);
  const model = modelForGroq(conversation);
  const controller = new AbortController();
  const draft: AiMsg = { id: input.retry?.replaceId ?? msgId(), role: 'assistant', text: '', ts: Date.now() };
  runs.set(chatId, {
    chatId,
    chatTitle: input.chatTitle,
    status: 'running',
    step: turnPrefs.deepThinking && model !== GROQ_VISION_MODEL ? 'Thinking deeply' : 'Thinking',
    browserSteps: 0,
    maxSteps: 6,
    browser: false,
    streamText: '',
    segment: 0,
    message: draft,
    replaceId: input.retry?.replaceId,
    model,
    researchPaused: turnPrefs.researchMode && model === GROQ_VISION_MODEL,
    startedAt: Date.now(),
    controller,
    needsYou: false,
  });
  emit();
  return execute(input, controller, draft, conversation).finally(() => {
    if (browserOwner === chatId) browserOwner = null;
    runs.delete(chatId);
    emit();
  });
}

/** Memory for one reply: off, unavailable (with the reason), or ready. Writes are off when the user asked for privacy. */
type MemoryTurn =
  | { state: 'off' }
  | { state: 'unavailable'; reason: string }
  | { state: 'ready'; scope: string; store: MemoryStore; writable: boolean };

async function memoryForReply(enabled: boolean, latestText: string): Promise<MemoryTurn> {
  if (!enabled) return { state: 'off' };
  try {
    const scope = await resolveMemoryScope();
    return { state: 'ready', scope, store: readStore(scope), writable: !isPrivacyRequest(latestText) };
  } catch (err) {
    return { state: 'unavailable', reason: err instanceof MemoryError ? err.message : 'Memory is unavailable right now.' };
  }
}

async function execute(
  input: StartRunInput,
  ac: AbortController,
  draft: AiMsg,
  conversation: ChatMsg[],
): Promise<RunOutcome> {
  const { chatId, retry } = input;
  const history = input.history;
  const lastUser = history[history.length - 1];
  const turnPrefs = loadAiPrefs();
  const chatTitle = input.chatTitle;
  // Persistent memory for this reply. Read before the reply starts; writes are checked again at each change.
  const memory = await memoryForReply(turnPrefs.memoryEnabled, lastUser.text ?? '');
  const memoryWrites = memory.state === 'ready' && memory.writable;
  // The memory tools are offered only when the user's latest message asks for that kind of change.
  const memoryTools = memoryWrites ? MEMORY_TOOLS.filter((t) => (t.function.name === 'remember_memory' ? hasRememberIntent(lastUser.text ?? '') : hasForgetIntent(lastUser.text ?? ''))) : [];
  const chips: AiToolChip[] = retry?.keepChips ? [...retry.keepChips] : [];
  // The task's plan and verified steps. A retry rebuilds them from the saved progress chip.
  const progress = BrowserProgress.fromChips(retry?.keepChips ?? []);
  let progressStop = '';
  const stored = loadAiStore().chats.find((c) => c.id === chatId);
  let expected: readonly AiMsg[] = retry && stored ? stored.messages : history;
  let proposed: string | undefined;
  // A task plan proposed in this reply (waiting for the user), and the plan being followed (approved).
  let proposedPlan: TaskPlan | undefined;
  // Labels and results of the successful tool calls in this reply. A plan step can only be done with one of these as evidence.
  const evidenceTexts: string[] = [];
  let finalText = '';
  let partial = '';
  let aborted = false;
  let failed = false;
  let webSearchSkipped = false;
  // Why web search did not run for this reply, if it was asked for. Shown to the user as a chip.
  let webSearchSkipReason: WebSearchSkipReason | undefined;
  // Why research could not run for this reply (the service said so). Shown to the user as a chip.
  let researchSkipReason: Extract<ResearchStatus, { available: false }>['reason'] | undefined;
  // The sources this reply can cite: the chat's earlier sources plus any found here. Null when research is off.
  let ledger: ResearchLedger | null = null;
  // The most images left out of any one request in this reply, to report to the user.
  let imagesLeftOut = 0;
  let needsYou = false;
  let cause: string | undefined;
  const matchesTurn = () => sameTranscript(loadAiStore().chats.find((c) => c.id === chatId)?.messages, expected);
  const saveReply = (reply: AiMsg) => {
    const commitResult = commit(chatId, expected, (messages) => {
      const replaceId = retry?.replaceId ?? reply.id;
      return messages.some((m) => m.id === replaceId)
        ? messages.map((m) => (m.id === replaceId ? reply : m))
        : [...messages, reply];
    });
    if (commitResult) expected = commitResult.messages;
    return commitResult;
  };
  // Plan state is saved in the same way as a reply: only if the chat still matches what this reply started from.
  const updateTranscript = (update: (messages: AiMsg[]) => AiMsg[]) => {
    const result = commit(chatId, expected, update);
    if (result) expected = result.messages;
    return result;
  };
  const savePlanState = (plan: TaskPlan) => {
    const saved = !!updateTranscript((messages) => messages.map((m) => (m.plan?.id === plan.id ? { ...m, plan } : m)));
    if (saved) rememberTask(plan, false);
    return saved;
  };
  // Task memory follows the plan. A plan is only created in memory when it was proposed in a non-private reply.
  const rememberTask = (plan: TaskPlan, create: boolean) => {
    if (memory.state !== 'ready' || !memory.writable) return;
    try {
      const state = TASK_STATE_FROM_PLAN[plan.status] ?? 'pending';
      const remaining = plan.steps.filter((st) => st.status !== 'done').map((st) => st.text);
      const current = readStore(memory.scope);
      const exists = current.items.some((i) => i.kind === 'task' && i.planId === plan.id);
      if (!exists && !create) return;
      writeStore(memory.scope, recordTaskState(current, { planId: plan.id, chatId, goal: plan.goal, state, remaining }, Date.now()));
    } catch {
      useStore.getState().toast('This plan could not be saved to memory. The chat still has it.');
    }
  };
  const recordAction = (receipt: AiToolChip) => {
    chips.push(receipt);
    const commitResult = saveReply({ ...draft, text: 'See the app action results.', chips: [...chips] });
    if (!commitResult?.saved) {
      useStore.getState().toast(`${receipt.ok ? 'App action result' : 'App action did not complete'}: ${receipt.label}. Receipt not saved in this chat.`);
    }
  };

  // Keeps the saved progress chip current, so an interrupted task can be resumed from its last verified step.
  const syncLedger = () => {
    if (!progress.dirty) return;
    progress.dirty = false;
    const ledger = progress.toChip();
    const at = chips.findIndex((c) => c.detail?.startsWith(LEDGER_DETAIL_PREFIX));
    if (at >= 0) chips[at] = ledger;
    else chips.unshift(ledger);
    saveReply({ ...draft, text: 'See the app action results.', chips: [...chips] });
  };

  // The browser is shared: only one chat may hold it. Other chats still answer without browser tools.
  // One read-only snapshot per reply. It tells the reply where the browser is now, so a reload or a new reply does not
  // start from "no link" when the live session still has a page. It does not tag controls or change any index.
  const savedSessionId = await activeBrowserSessionId().catch(() => null);
  const browserSnapshot: BrowserContextSnapshot | null = savedSessionId ? await browserContextSnapshot(savedSessionId) : null;
  const sessionOpen = browserSnapshot?.status === 'ok';
  const browserFree = !browserOwner || browserOwner === chatId;
  const browserEnabled = sessionOpen && !Capacitor.isNativePlatform() && browserFree;
  if (browserEnabled) {
    browserOwner = chatId;
    patch(chatId, { browser: true });
  }
  const browserBusyElsewhere = sessionOpen && !browserFree;
  const snapshotUrl = browserSnapshot?.status === 'ok' ? browserSnapshot.url : '';
  const snapshotOrigin = snapshotUrl ? browserOrigin(snapshotUrl) : null;
  const contextTrusted = Boolean(snapshotOrigin && isBrowserSiteTrusted(snapshotUrl));
  let maxRounds = 6;

  try {
    let mode: ChatMode = 'answer';
    let requestAnalysis: RequestAnalysis | null = null;
    // Why the classifier did not confirm a request. Stays null when it returned a clear mode.
    let classifierIssue: 'classifier_failed' | 'classifier_malformed' | 'no_text' | null = null;
    if (lastUser.text) {
      try {
        const raw = await groqChat([
          { role: 'system', content: CLASSIFIER_PROMPT },
          { role: 'user', content: classifierInput(history) },
        ], { json: true, temperature: 0, signal: ac.signal });
        const analysis = readRequest(raw);
        if (analysis) { mode = analysis.mode; requestAnalysis = analysis; }
        else classifierIssue = 'classifier_malformed';
      } catch (err) {
        ac.signal.throwIfAborted();
        if (isGroqAuthError(err)) throw err;
        if (err instanceof GroqError && err.kind === 'rate_limit' && (err.retryAfterSec === undefined || err.retryAfterSec > 4)) throw err;
        // groqChat already retried transient, network, and parse failures once. Unknown intent stays read-only, and Thiã is told.
        classifierIssue = 'classifier_failed';
      }
    } else {
      classifierIssue = 'no_text';
    }
    // One read of the Settings kill switch per turn: tool selection, the prompt, and the pause all use this value.
    let controlOn = loadAiPrefs().controlEnabled;
    const trusted = isBrowserSiteTrusted(lastBrowserPageUrl() ?? '');
    if (mode !== 'action' && browserEnabled && isBrowserFollowUpIntent(lastUser.text, {
      browserOpen: sessionOpen, siteTrusted: trusted, controlEnabled: controlOn, recentBrowserContext: hasRecentBrowserContext(history),
    })) mode = 'action';
    // A plan the user approved is carried out as an action. The Approve button sends a fixed text, so typed text cannot do this.
    const activePlan = activePlanFrom(history);
    if (activePlan && lastUser.text === PLAN_APPROVED_TEXT) mode = 'action';
    // A complex request is planned first, in a read-only reply. Nothing changes until the user approves the plan.
    const planning = !retry && !activePlan && mode === 'action' && requestAnalysis?.complexity === 'complex';
    let livePlan: TaskPlan | null = activePlan;
    // AI control is a Settings kill switch. A browser task pauses here with a one-tap choice instead of failing.
    if (browserEnabled && mode === 'action' && !retry && !controlOn && !planning) {
      const answer = await askBrowserApproval(chatId, ac.signal, 'AI control', 'AI control is off. Turn it on so Thiã can work in the browser and make app changes.', 'control');
      if (answer === 'manual') {
        throw new ControlPaused('AI control stayed off, so I did not start the browser task. Turn AI control on in Settings or in the chat, then send the request again.');
      }
      saveAiPrefs({ ...loadAiPrefs(), controlEnabled: true });
      controlOn = true;
    }
    const canWrite = !planning && !retry?.readOnly && mode === 'action' && !retry && controlOn;
    // A retried browser task carries its saved progress. It may continue in the browser; app writes stay blocked on retry.
    const resumeBrowser = Boolean(retry?.keepChips) && canResumeBrowser({ hasSavedProgress: progress.hasLedger, mode, controlOn });
    // The reason app changes are off for this reply, so the prompt and refusals can explain it.
    const writeBlock: WriteBlock | null = canWrite ? null
      : !controlOn ? 'control_off'
        : retry ? 'retry'
          : classifierIssue;
    const browserActions = browserEnabled && !planning && (canWrite || resumeBrowser);
    maxRounds = browserActions ? BROWSER_STEP_LIMIT : 6;
    patch(chatId, { maxSteps: maxRounds });
    // Browser tasks get one web search, in the first round only. Research mode keeps its own search.
    const browserSearch = browserActions && !turnPrefs.researchMode;
    // Research runs through the independent service when it is available, for every model. If it is not,
    // a text model keeps its built-in search, and the reply says when research could not run.
    const research: ResearchStatus = turnPrefs.researchMode && mode !== 'chat' ? await researchApi.status() : { available: false, reason: 'not_configured' };
    const researchOn = research.available;
    const tools = mode === 'chat' ? memoryTools : toolsForGroq(conversation, [
      ...(researchOn ? RESEARCH_TOOLS : []),
      ...(!researchOn && turnPrefs.researchMode ? [BROWSER_SEARCH_TOOL] : []),
      ...READ_TOOLS,
      ...(browserEnabled ? BROWSER_READ_TOOLS : []),
      ...(canWrite ? APP_TOOLS : []),
      ...(browserActions ? [...BROWSER_ACTION_TOOLS, ...BROWSER_PLAN_TOOLS] : []),
      // One web search, offered only in the first round, so Thiã learns the site before it acts.
      ...(browserSearch ? [BROWSER_SEARCH_TOOL] : []),
      ...(planning ? [PROPOSE_PLAN_TOOL] : []),
      ...(livePlan && !planning ? [UPDATE_PLAN_STEP_TOOL] : []),
      ...memoryTools,
    ]);
    const nativeSearchOffered = tools.some((tool) => tool.type === 'browser_search');
    // Built-in search asked for by a browser task, but not offered: the image model in use does not accept it.
    if (browserSearch && mode !== 'chat' && !nativeSearchOffered) {
      webSearchSkipReason = webSearchSkipReason ?? 'model_images';
      webSearchSkipped = true;
    }
    // Research asked for, but neither the service nor the built-in search could run for this reply.
    if (turnPrefs.researchMode && mode !== 'chat' && !research.available && !nativeSearchOffered) {
      researchSkipReason = research.reason;
    }
    patch(chatId, { researchPaused: !researchOn && !nativeSearchOffered && turnPrefs.researchMode && mode !== 'chat' });
    const allowedCalls = new Set(tools.flatMap((tool) => (tool.function ? [tool.function.name] : [])));
    const readCalls = new Set([...READ_TOOLS, ...(browserEnabled ? BROWSER_READ_TOOLS : []), ...RESEARCH_TOOLS].map((tool) => tool.function?.name));
    const basePrompt = buildSystemPrompt({
      mode: !canWrite && mode === 'action' ? 'answer' : mode,
      writeToolsAvailable: canWrite,
      writeBlock,
      readToolsAvailable: [...readCalls].some((name) => name && allowedCalls.has(name)),
      webSearchAvailable: nativeSearchOffered,
      researchTools: researchOn,
      researchUnavailable: researchSkipReason && !research.available ? researchUnavailableText(research.reason) : null,
      browserAvailable: browserEnabled,
      browserActionsAvailable: browserActions,
      // From the live check: a saved session that cannot be read is not described as a closed browser.
      browserSession: browserSnapshot === null ? 'none' : browserSnapshot.status === 'ok' ? 'readable' : 'unreadable',
    }) + (browserBusyElsewhere ? `\n${BROWSER_BUSY_TEXT}` : '')
      + `\n\n${browserContextBlock({ snapshot: browserSnapshot, origin: snapshotOrigin, trusted: contextTrusted, checkpoint: progress.checkpoint })}`;
    // Saved memory for this request, kept apart from the conversation. Unavailable memory is said so, not implied.
    const memorySection = mode === 'chat' ? '' : memory.state === 'ready'
      ? memoryPromptBlock(recall(memory.store, lastUser.text ?? '', Date.now()))
      : memory.state === 'unavailable'
        ? `Memory is unavailable for this reply (${memory.reason}). Do not claim to remember anything from earlier conversations.`
        : '';
    const systemPrompt = retry?.keepChips?.some((c) => !c.detail?.startsWith(LEDGER_DETAIL_PREFIX))
      ? `${basePrompt}\nRecorded app actions already completed in this turn: ${retry.keepChips.filter((c) => !c.detail?.startsWith(LEDGER_DETAIL_PREFIX)).map((c) => `${c.label} (${c.ok ? 'done' : 'not completed'})`).join('; ')}. Do not repeat them; finish answering the user in plain language.`
      : basePrompt;
    const apiMsgs: ChatMsg[] = [{ role: 'system', content: systemPrompt }, ...conversation];
    // The sources this chat already knows (from earlier replies, marked as not re-checked) plus any found in this reply.
    ledger = research.available ? new ResearchLedger(seedFromMessages(history)) : null;
    const failures = new Map<string, number>();
    let pendingImage: string | null = null;
    let completed = false;
    let stuckLabel = '';
    let stuckDetail = '';
    let nudges = 0;
    let declines = 0;
    let declineStop = false;
    rounds: for (let round = 0; round < maxRounds; round++) {
      ac.signal.throwIfAborted();
      // Every round sees the task's verified progress, so it continues from the last verified step.
      const researchSection = ledger ? researchPromptBlock(ledger) : '';
      // The approved plan (or the planning rules) is kept apart from the conversation, and updated as steps finish.
      const planSection = planning ? planningInstructions(requestAnalysis?.missing ?? []) : livePlan ? planContextBlock(livePlan) : '';
      apiMsgs[0] = { role: 'system', content: [systemPrompt, memorySection, planSection, progress.hasLedger ? progress.render() : '', researchSection].filter(Boolean).join('\n\n') };
      // Browser tasks think harder; the user accepts slower replies for a better result.
      const roundTools = browserSearch && round > 0 ? tools.filter((tool) => tool !== BROWSER_SEARCH_TOOL) : tools;
      // Every image in this request (attachments and screenshots) shares the model's limit.
      const budget = fitImageBudget(apiMsgs, imageLimitFor(modelForGroq(apiMsgs)));
      imagesLeftOut = Math.max(imagesLeftOut, budget.omitted);
      const { text: response, toolCalls, webSearchSkipped: skippedSearch, webSearchSkipReason: roundSkip } = await groqStream(budget.messages, {
        signal: ac.signal,
        tools: roundTools,
        deepThinking: turnPrefs.deepThinking,
        onDelta: (value) => {
          ac.signal.throwIfAborted();
          partial = value;
          patch(chatId, { streamText: value });
        },
      });
      if (skippedSearch) webSearchSkipped = true;
      if (roundSkip) webSearchSkipReason = webSearchSkipReason ?? roundSkip;
      ac.signal.throwIfAborted();
      if (!toolCalls.length) {
        const asksUser = /\?\s*$/.test(response.trim());
        if (browserActions && !asksUser && !DONE_MARK.test(response) && nudges < MAX_NUDGES && round < maxRounds - 1) {
          // Thiã stopped to talk instead of working. Ask it to keep going on the task.
          nudges += 1;
          apiMsgs.push({ role: 'assistant', content: response });
          apiMsgs.push({ role: 'user', content: 'The task is not finished. Take the next step now with a tool. If the task is finished, reply starting with DONE and a short report.' });
          partial = '';
          patch(chatId, { streamText: '', segment: round + 1, step: 'Thinking' });
          continue rounds;
        }
        finalText = response.replace(DONE_MARK, '').trim() || response.trim();
        completed = true;
        break;
      }
      apiMsgs.push({ role: 'assistant', content: response, tool_calls: toolCalls });
      for (const tc of toolCalls) {
        ac.signal.throwIfAborted();
        const name = tc.function.name;
        const write = !readCalls.has(name);
        let args: Record<string, unknown> | undefined;
        try {
          const value: unknown = JSON.parse(tc.function.arguments);
          if (value && typeof value === 'object' && !Array.isArray(value)) args = value as Record<string, unknown>;
        } catch { /* Invalid arguments are never executed. */ }
        if (args && MEMORY_TOOL_NAMES.has(name) && allowedCalls.has(name) && memoryWrites) {
          // Memory writes are verified in storage before they are reported. The chip says only what was verified.
          const out = runMemoryTool(memory.scope, name, args, lastUser.text ?? '');
          chips.push({ label: out.label, ok: out.ok, detail: out.detail });
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: out.ok, result: out.modelText }) });
          continue;
        }
        if (args && name === 'propose_plan' && allowedCalls.has(name)) {
          const built = buildProposal(args as unknown as ProposalInput, [...chatEvidence(history), ...evidenceTexts]);
          if ('error' in built) {
            apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: false, result: built.error }) });
            continue;
          }
          proposedPlan = { ...built.plan, id: msgId(), status: 'proposed' };
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: true, result: 'Plan recorded for the user to review. Nothing has been changed.' }) });
          finalText = 'Here is the plan for your review. Nothing has been changed yet.';
          completed = true;
          break rounds;
        }
        if (args && name === 'update_plan_step' && livePlan && allowedCalls.has(name)) {
          const applied = applyStepUpdate(livePlan, args as unknown as StepUpdate, [...evidenceSince(expected, livePlan.id), ...evidenceTexts]);
          if ('refused' in applied) {
            apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: false, result: applied.refused }) });
            continue;
          }
          livePlan = applied.plan;
          if (!savePlanState(livePlan)) {
            finalText = 'This chat changed while I was working, so the plan step was not recorded. Nothing else was changed.';
            completed = true;
            break rounds;
          }
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: true, result: applied.message }) });
          if (shouldStopForFailures(livePlan)) {
            const reasons = livePlan.steps.filter((s) => s.status === 'failed').map((s) => s.reason).filter(Boolean).join(' ');
            livePlan = { ...livePlan, status: 'stopped', note: 'Stopped after repeated failed steps.' };
            savePlanState(livePlan);
            finalText = `The plan stopped because two steps failed. ${reasons} Tell me how you want to continue, or ask for a new plan.`;
            completed = true;
            break rounds;
          }
          continue;
        }
        if (!args || !allowedCalls.has(name) || (write && !canWrite)) {
          const refusal = write && !canWrite
            ? (writeBlock === 'control_off' ? 'AI control is off in Settings. Nothing was changed.' : 'App changes are not available for this reply. Nothing was changed.')
            : 'This tool or its arguments are not allowed for this reply.';
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: false, result: refusal }) });
          continue;
        }
        if (ledger && RESEARCH_TOOL_NAMES.has(name)) {
          // Research: reads only. It is recorded as a chip, not as an app change, and never needs approval.
          const out = await runResearchTool(name, args, ledger, researchApi);
          ac.signal.throwIfAborted();
          chips.push(out.chip);
          if (out.chip.ok) evidenceTexts.push(`${out.chip.label}: ${out.modelText}`);
          patch(chatId, { step: out.step });
          apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: out.chip.ok, result: out.modelText }) });
          continue;
        }
        if (requiresApproval(name, args)) {
          // Live check: the kill switch may have been turned off since this turn started.
          const controlNow = loadAiPrefs().controlEnabled;
          const plan = controlNow ? prepareApproval(name, args, chatId) : null;
          // A guide deletion refused before approval is a definite answer, not a failed attempt.
          // It is saved as a plain reply with a receipt, so Retry is not offered for it.
          const refusal = controlNow && name === 'delete_guide' && !plan ? explainGuideDeleteRefusal(args, history) : null;
          if (plan && addPlan(plan)) {
            proposed = plan.id;
            finalText = 'Review this change before approving it.';
          } else if (refusal) {
            chips.push({ label: 'Guide not deleted', ok: false, detail: refusal.detail });
            finalText = refusal.text;
            completed = true;
          } else {
            failed = true;
            finalText = controlNow
              ? 'I couldn’t prepare that change for approval. Nothing was applied for that request.'
              : 'AI control is off in Settings, so I did not prepare that change. Nothing was applied.';
          }
          break rounds;
        }
        const isBrowser = name.startsWith('browser_');
        if (isBrowser) patch(chatId, { browserSteps: (runs.get(chatId)?.browserSteps ?? 0) + 1 });
        const browserSteps = runs.get(chatId)?.browserSteps ?? 0;
        const stepText = describeStep(name, args);
        patch(chatId, { step: isBrowser && maxRounds > 6 ? `${stepText} (step ${browserSteps}/${maxRounds})` : `${stepText}…` });
        const result = await executeTool(name, args, {
          images: lastUser.images,
          progress,
          controlEnabled: (canWrite || resumeBrowser) && loadAiPrefs().controlEnabled,
          pointClicksAllowed: POINT_CLICK_REQUEST.test(lastUser.text ?? ''),
          askBrowserApproval: (label, reason) => askBrowserApproval(chatId, ac.signal, label, reason),
          browserAlwaysAllowed: browserAlwaysChats.has(chatId),
          onBrowserAlwaysAllow: () => { browserAlwaysChats.add(chatId); },
        });
        if (result.label.startsWith(NEEDS_YOU_LABEL)) {
          needsYou = true;
          patch(chatId, { needsYou: true });
        }
        if (result.ok) evidenceTexts.push(`${result.label}: ${String(result.detail ?? '')}`);
        if (write || (!result.ok && isBrowser)) recordAction({ label: result.label, ok: result.ok, detail: result.detail });
        // The tool layer recorded this step. Here: save the ledger, and stop if steps keep failing.
        syncLedger();
        if (progress.stopReason) progressStop = progress.stopReason;
        if (result.image) pendingImage = result.image;
        ac.signal.throwIfAborted();
        apiMsgs.push({ role: 'tool', tool_call_id: tc.id, name, content: JSON.stringify({ ok: result.ok, result: result.detail }) });
        const declined = !result.ok && result.label.startsWith(NEEDS_YOU_LABEL) && /chose to do this step/.test(result.detail ?? '');
        if (declined) {
          declines += 1;
          if (declines >= 2) declineStop = true;
        } else if (!result.ok && isBrowser) {
          const signature = `${name}:${tc.function.arguments}`;
          const count = (failures.get(signature) ?? 0) + 1;
          failures.set(signature, count);
          if (count >= 2) { stuckLabel = result.label; stuckDetail = String(result.detail ?? '').split('\n')[0].slice(0, 240); }
        }
      }
      if (pendingImage) {
        // Keep only the newest screenshot in the conversation; older ones become a short note.
        for (let i = 0; i < apiMsgs.length; i++) {
          const msg = apiMsgs[i];
          if (!Array.isArray(msg.content)) continue;
          const first = msg.content[0];
          if (first?.type !== 'text' || !first.text.startsWith(SCREENSHOT_NOTE)) continue;
          apiMsgs[i] = { ...msg, content: msg.content.map((part) => (part.type === 'image_url' ? { type: 'text' as const, text: '[Earlier screenshot removed]' } : part)) };
        }
        apiMsgs.push({
          role: 'user',
          content: [
            { type: 'text', text: `${SCREENSHOT_NOTE} Read the page from this image. Click by name or index, and use pixel clicks only when the user asked for them.` },
            { type: 'image_url', image_url: { url: pendingImage } },
          ],
        });
        pendingImage = null;
      }
      if (declineStop) {
        finalText = 'You chose to do this step yourself, so I stopped here. Tell me when it is done and I can continue.';
        completed = true;
        break rounds;
      }
      if (progressStop) {
        finalText = `${progressStop} I stopped here so I do not keep guessing. Tell me how you want to continue, or handle this step in the live view.`;
        completed = true;
        break rounds;
      }
      if (stuckLabel) {
        // The same step failed twice. Stop this task and say exactly what happened, instead of guessing again.
        finalText = `I tried "${stuckLabel}" twice and it did not work. ${stuckDetail} I stopped here so I do not click the wrong thing. You can handle this step in the live view, then ask me to continue.`;
        completed = true;
        break rounds;
      }
      partial = '';
      patch(chatId, { streamText: '', segment: round + 1, step: 'Thinking' });
    }
    if (!completed && !proposed && !failed) {
      failed = true;
      finalText = browserActions
        ? `I reached the step limit for this browser task (${maxRounds} steps). Tell me to continue, or do the next step yourself in the live browser.`
        : 'I reached the limit for checking the app. Try a more specific request.';
    }
  } catch (e) {
    aborted = ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError') || (e instanceof Error && e.name === 'AbortError');
    failed = !aborted;
    if (e instanceof ControlPaused) {
      finalText = e.message;
      failed = false;
    } else if (aborted) finalText = chips.length ? 'Reply stopped. See the recorded app action results.' : partial ? `${partial} (stopped)` : '';
    else {
      finalText = formatErrorReply(e instanceof Error ? e.message : String(e), partial);
      cause = splitErrorReply(finalText).cause;
    }
  }

  try {
    if (!matchesTurn()) {
      if (proposed) takePlan(proposed, chatId);
      if (!aborted) useStore.getState().toast(`“${chatTitle}” changed elsewhere. The unfinished reply was not saved.`);
      return { status: 'discarded', cause: 'This chat changed elsewhere.' };
    }
    if (!finalText.trim() && !chips.length && !aborted) {
      failed = true;
      finalText = 'Groq returned an empty reply. Try again.';
    }
    if (retry && aborted) {
      if (isViewing(chatId)) useStore.getState().toast(retry.replaceId ? 'Stopped. The original reply was kept.' : 'Reply stopped.');
      return { status: 'stopped' };
    }
    if (retry && failed && !aborted && retry.replaceId) {
      const reason = splitErrorReply(finalText).cause;
      if (isViewing(chatId)) useStore.getState().toast(`Could not retry: ${reason}. The original reply was kept.`);
      return { status: 'failed', cause: reason };
    }

    // A retried reply keeps its earlier chips, so each notice is added once.
    if (webSearchSkipReason && !chips.some((c) => c.label === 'Web search not used')) chips.push(webSearchSkipChip(webSearchSkipReason));
    if (researchSkipReason && !chips.some((c) => c.label === 'Web research not used')) chips.push(researchUnavailableChip(researchSkipReason));
    // Citations: [S1]-style markers become links to the recorded source. A marker with no recorded source is reported.
    let replySources: ResearchSource[] | undefined;
    if (ledger && ledger.size > 0) {
      const all = ledger.list();
      const resolved = resolveCitations(finalText, all);
      finalText = resolved.text;
      replySources = all;
      // Research memory: only sources checked in this reply. Earlier sources were saved when they were checked.
      const fresh = all.filter((src) => src.checkedBy !== 'earlier');
      if (memoryWrites && fresh.length) {
        try {
          writeStore(memory.scope, recordResearch(readStore(memory.scope), fresh.map((src) => ({ title: src.title, url: src.url, snippet: src.excerpt, publishedAt: src.publishedAt })), chatId, Date.now()));
        } catch {
          useStore.getState().toast('Sources from this reply could not be saved to memory.');
        }
      }
      if (resolved.unknown.length && !chips.some((c) => c.label === 'Unlisted source cited')) {
        chips.push({ label: 'Unlisted source cited', ok: false, detail: `The reply cited ${resolved.unknown.join(', ')}, which is not in this chat's source list. Treat that claim as unchecked.` });
      }
    }
    if (imagesLeftOut > 0 && !chips.some((c) => c.label === 'Image limit reached')) chips.push(imageLimitChip(imagesLeftOut));
    let messageId: string | undefined;
    if (finalText || chips.length) {
      // A new proposal replaces any earlier proposal still waiting for the user.
      if (proposedPlan) {
        const replaced = expected.flatMap((m) => (m.plan?.status === 'proposed' ? [m.plan] : []));
        updateTranscript((messages) => messages.map((m) => (m.plan?.status === 'proposed' ? { ...m, plan: { ...m.plan, status: 'superseded' as const } } : m)));
        for (const plan of replaced) rememberTask({ ...plan, status: 'superseded' }, false);
        rememberTask(proposedPlan, true);
      }
      const assistant: AiMsg = {
        ...draft, text: finalText, ts: Date.now(), chips: chips.length ? [...chips] : undefined,
        planId: proposed, error: failed || aborted, ...(replySources ? { sources: replySources } : {}),
        ...(proposedPlan ? { plan: proposedPlan } : {}),
      };
      messageId = assistant.id;
      const commitResult = saveReply(assistant);
      if (!commitResult?.saved && isViewing(chatId)) useStore.getState().toast('This reply could not be saved on this device.');
      if (turnPrefs.readAloud && assistant.text && !assistant.error && isViewing(chatId)) {
        void speak(assistant.text).then((ok) => { if (!ok && isViewing(chatId)) useStore.getState().toast('Read aloud is not available on this device'); });
      }
    }

    // Background completion notices. Silent when the user is already looking at this chat.
    if (!isViewing(chatId) && !aborted) {
      const open = { label: 'Open', run: () => openAiChat(chatId) };
      if (needsYou) useStore.getState().toast(`Thiã needs you in the live browser for “${chatTitle}”.`, undefined, open);
      else if (failed) useStore.getState().toast(`Thiã could not finish “${chatTitle}”.`, undefined, open);
      else useStore.getState().toast(proposed ? `Thiã has a change ready to approve in “${chatTitle}”.` : `Thiã finished “${chatTitle}”.`, undefined, open);
    }
    if (needsYou && !aborted) return { status: 'needs-you', messageId, webSearchSkipped };
    if (aborted) return { status: 'stopped', messageId };
    if (failed) return { status: 'failed', cause: cause ?? splitErrorReply(finalText).cause, messageId, webSearchSkipped };
    return { status: 'done', messageId, webSearchSkipped };
  } finally {
    if (browserOwner === chatId) browserOwner = null;
    patch(chatId, { browser: false });
  }
}
