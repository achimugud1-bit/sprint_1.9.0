// Routing and usage for Groq AI in Settings (Phase 6). Shows which slot answers, what happened today, provider
// cooldowns, and optional daily limits. Counts are not bills: costs are list-price estimates.
import { useEffect, useState } from 'react';
import { useStore } from '../store/useStore';
import { useAiSlots } from '../lib/aiSlots';
import {
  fallbackSentence,
  fetchAiUsage,
  formatCount,
  formatUsd,
  outcomeLabel,
  parseLimitInput,
  providerName,
  saveAiLimits,
  type AiUsageSummary,
} from '../lib/aiUsage';

function clock(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`;
}

export function AiUsagePanel() {
  const toast = useStore((s) => s.toast);
  const slots = useAiSlots();
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [requestsText, setRequestsText] = useState('');
  const [costText, setCostText] = useState('');
  const [limitError, setLimitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const next = await fetchAiUsage();
      setUsage(next);
      setLoadError(null);
      setRequestsText(next.limits.dailyRequests ? String(next.limits.dailyRequests) : '');
      setCostText(next.limits.dailyCostUsd ? String(next.limits.dailyCostUsd) : '');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Usage could not be loaded.');
    }
  };

  // Reload on open and whenever the slots change (a key or model was saved or removed).
  useEffect(() => { void load(); }, [slots]);

  const saveLimits = async () => {
    const requests = parseLimitInput(requestsText, 'requests');
    const cost = parseLimitInput(costText, 'cost');
    if (requests === 'invalid' || cost === 'invalid') {
      setLimitError('Enter a whole number from 1 to 100000 for requests, and an amount from 0.01 to 100000 for cost. Leave a box empty for no limit.');
      return;
    }
    setLimitError(null);
    setBusy(true);
    try {
      await saveAiLimits({ dailyRequests: requests, dailyCostUsd: cost });
      toast('Daily limits saved');
      await load();
    } catch (error) {
      setLimitError(error instanceof Error ? error.message : 'The limits could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!usage) {
    return (
      <div className="mt-3 pt-3 border-t border-line">
        <div className="text-sm font-semibold">Routing and usage</div>
        {loadError
          ? <p className="text-sm text-amber mt-1">{loadError}</p>
          : <p className="text-xs text-muted mt-1">Loading…</p>}
      </div>
    );
  }

  const primary = usage.routing.primary;
  return (
    <div className="mt-3 pt-3 border-t border-line">
      <div className="text-sm font-semibold">Routing and usage</div>
      <div className="text-xs text-muted mt-0.5">Today ({usage.day}, UTC). Resets at {clock(usage.resetAt)}.</div>

      <div className="text-xs mt-2">
        {primary
          ? <>Chat uses <strong>Slot {primary.slot}</strong> · {providerName(primary.provider)} · <span className="font-mono">{primary.model}</span>. {primary.reason}.</>
          : <span className="text-amber">{usage.routing.note ?? 'No slot can answer chat right now.'}</span>}
      </div>
      {usage.routing.rejected.map((item) => (
        <div key={`${item.slot}-${item.reason}`} className="text-xs text-muted mt-0.5">
          Slot {item.slot} ({providerName(item.provider)}) is skipped: {item.reason}.
        </div>
      ))}

      <div className="text-xs mt-2">
        Requests {formatCount(usage.requests)} · answered {formatCount(usage.okRequests)} · failed {formatCount(usage.failures)} · fallbacks {formatCount(usage.fallbacks)} · blocked {formatCount(usage.blocked)}
      </div>
      <div className="text-xs text-muted mt-0.5">
        Tokens reported by the provider: {formatCount(usage.tokens.promptReported)} in, {formatCount(usage.tokens.completionReported)} out
        {usage.tokens.reportedReplies ? ` (${formatCount(usage.tokens.reportedReplies)} replies)` : ''}.
        {usage.tokens.unreportedReplies > 0 ? ` ${formatCount(usage.tokens.unreportedReplies)} replies had no provider count and are not estimated.` : ''}
      </div>
      <div className="text-xs text-muted mt-0.5">
        Estimated cost: {formatUsd(usage.estimatedCostUsd)}
        {usage.pricedReplies ? ` for ${formatCount(usage.pricedReplies)} replies, at list price from the provider's reported tokens. This is an estimate, not a bill.` : '.'}
      </div>

      {usage.warnings.map((warning) => (
        <p key={warning} className="text-sm text-amber mt-1.5">{warning}</p>
      ))}
      {usage.cooldowns.map((item) => (
        <p key={item.provider} className="text-sm text-amber mt-1.5">
          {providerName(item.provider)} is rate limited for your account until {clock(item.untilIso)}. Requests wait for that time. Other keys are not used to get around it.
        </p>
      ))}

      {usage.recent.length > 0 && (
        <div className="mt-2.5">
          <div className="text-xs font-semibold">Recent</div>
          {usage.recent.map((row) => (
            <div key={`${row.at}-${row.slot}-${row.outcome}`} className="text-xs text-muted mt-0.5">
              {clock(row.at)} · {row.slot ? `Slot ${row.slot}` : 'No slot'} · {providerName(row.provider)}
              {row.model ? <> · <span className="font-mono">{row.model}</span></> : null} · {outcomeLabel(row.outcome)}
              {fallbackSentence(row) ? <> · {fallbackSentence(row)}</> : null}
            </div>
          ))}
        </div>
      )}

      <div className="mt-2.5">
        <div className="text-xs font-semibold">Daily limits</div>
        <div className="flex gap-2 mt-1.5 flex-wrap items-end">
          <label className="text-xs text-muted flex flex-col gap-1">
            Requests per day
            <input className="input min-w-[130px]" inputMode="numeric" placeholder="No limit" value={requestsText} onChange={(e) => setRequestsText(e.target.value)} aria-label="Daily request limit" />
          </label>
          <label className="text-xs text-muted flex flex-col gap-1">
            Estimated cost per day (USD)
            <input className="input min-w-[130px]" inputMode="decimal" placeholder="No limit" value={costText} onChange={(e) => setCostText(e.target.value)} aria-label="Daily estimated cost limit" />
          </label>
          <button className="btn btn-primary" disabled={busy} onClick={saveLimits}>{busy ? 'Saving…' : 'Save limits'}</button>
        </div>
        {limitError && <p className="text-sm text-amber mt-1.5">{limitError}</p>}
        <p className="text-xs text-muted mt-1.5 leading-relaxed">
          Limits are checked before a request starts, and a reply already streaming is not stopped. Extra slots do not raise provider limits.
          Counts come from records the service saved. If a save failed, a count can be low.
        </p>
      </div>
    </div>
  );
}

export default AiUsagePanel;
