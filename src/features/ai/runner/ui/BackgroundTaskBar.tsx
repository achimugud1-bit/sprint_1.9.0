import { Sparkles } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { loadAiStore } from '../../chat/model/aiChat';
import { openAiChat, stopRun, useAiRuns } from '../model/aiRunner';

/**
 * Live status for Thiã replies that are running in the background. Shows the current step,
 * with one-tap Open (go to that chat) and Stop. Hidden while that chat is already on screen.
 */
export default function BackgroundTaskBar({ variant }: { variant: 'desktop' | 'mobile' }) {
  const runs = useAiRuns();
  const { pathname } = useLocation();
  const onAi = /^\/ai\/?$/i.test(pathname);
  const activeId = loadAiStore().activeId;
  const visible = runs.filter((run) => !(onAi && run.chatId === activeId));
  if (!visible.length) return null;
  const run = visible[0];
  const stopping = run.status === 'stopping';
  const shape = variant === 'desktop'
    ? 'hidden lg:flex sticky top-14 z-30 w-full items-center gap-3 border-b border-line bg-surface px-6 py-2'
    : 'lg:hidden fixed inset-x-2 top-[max(8px,env(safe-area-inset-top))] z-50 flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 shadow-lg';
  return (
    <div className={shape} role="status" aria-live="polite" data-variant={variant}>
      <Sparkles size={15} className="shrink-0 text-green" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold leading-tight">Thiã is working…</div>
        <div className="truncate text-xs text-muted">
          {stopping ? 'Stopping…' : `${run.chatTitle}: ${run.step}`}
          {visible.length > 1 ? ` · ${visible.length - 1} more` : ''}
        </div>
      </div>
      <button className="btn !py-1 !px-2.5 min-h-8" onClick={() => openAiChat(run.chatId)}>Open</button>
      <button className="btn !py-1 !px-2.5 min-h-8" disabled={stopping} onClick={() => stopRun(run.chatId)}>Stop</button>
    </div>
  );
}
