// Four AI key slots in Settings → Groq AI. Keys go to the browser service once and are never shown again in full.
// Each slot shows only its provider, model and last four characters. Only Groq is implemented, so it is the only
// provider offered.
import { useEffect, useState } from 'react';
import { useStore } from '../store/useStore';
import {
  AI_PROVIDERS,
  AI_SLOT_COUNT,
  AiSlotError,
  LEGACY_MIGRATION_TEXT,
  hasLegacyGroqKeyInBrowser,
  migrateLegacyGroqKey,
  removeAiSlot,
  saveAiSlot,
  useAiSlots,
  type AiSlot,
  type LegacyMigrationResult,
} from '../lib/aiSlots';
import { GROQ_CONSOLE } from '../lib/groq';

const GROQ = AI_PROVIDERS.groq;

function errorText(error: unknown): string {
  if (error instanceof AiSlotError && error.code === 'not_signed_in') return 'Sign in to cloud sync to save AI keys.';
  return error instanceof Error ? error.message : 'The AI key request failed. Try again.';
}

function SlotRow({ slot, saved, signedIn }: { slot: number; saved: AiSlot | undefined; signedIn: boolean }) {
  const toast = useStore((s) => s.toast);
  const configured = Boolean(saved?.configured);
  const [draft, setDraft] = useState('');
  const [model, setModel] = useState(saved?.model ?? GROQ.defaultTextModel);
  const [busy, setBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  useEffect(() => { setModel(saved?.model ?? GROQ.defaultTextModel); }, [saved?.model]);

  const save = async () => {
    setBusy(true);
    setRowError(null);
    try {
      const keyText = draft.trim();
      await saveAiSlot(slot, { provider: 'groq', model, ...(keyText ? { apiKey: keyText } : {}) });
      setDraft('');
      toast(keyText ? `Slot ${slot} key saved` : `Slot ${slot} model updated`);
    } catch (error) {
      setRowError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setRowError(null);
    try {
      await removeAiSlot(slot);
      toast(`Slot ${slot} removed`);
    } catch (error) {
      setRowError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2.5 pt-2.5 border-t border-line">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm font-semibold">Slot {slot}</span>
        <span className={`pill ${configured ? 'green' : ''}`}>{configured ? GROQ.label : 'empty'}</span>
        {configured && <span className="text-xs text-muted font-mono">{saved?.keyMasked}</span>}
      </div>
      <div className="flex gap-2 mt-2 flex-wrap">
        {configured && (
          <select className="input min-w-[180px]" value={model} disabled={!signedIn || busy} onChange={(e) => setModel(e.target.value)} aria-label={`Slot ${slot} model`}>
            {GROQ.textModels.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        )}
        <input
          type="password"
          className="input flex-1 min-w-[170px]"
          placeholder={configured ? 'Paste a new key to replace this one' : 'gsk_…'}
          value={draft}
          disabled={!signedIn || busy}
          autoComplete="off"
          onChange={(e) => setDraft(e.target.value)}
          aria-label={`Slot ${slot} key`}
        />
        <button
          className="btn btn-primary"
          disabled={!signedIn || busy || (!draft.trim() && (configured ? model === saved?.model : true))}
          onClick={save}
        >{busy ? 'Saving…' : draft.trim() || !configured ? 'Save' : 'Save model'}</button>
        {configured && (
          <button className="btn" disabled={!signedIn || busy} onClick={remove}>Remove</button>
        )}
      </div>
      {rowError && <p className="text-sm text-amber mt-1.5">{rowError}</p>}
    </div>
  );
}

export function AiKeySlots() {
  const slots = useAiSlots();
  const [signedIn, setSignedIn] = useState(true);
  const [legacyResult, setLegacyResult] = useState<LegacyMigrationResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [legacyPresent, setLegacyPresent] = useState(() => hasLegacyGroqKeyInBrowser());

  useEffect(() => {
    let alive = true;
    migrateLegacyGroqKey()
      .then((result) => {
        if (!alive) return;
        setLegacyResult(result);
        setLegacyPresent(hasLegacyGroqKeyInBrowser());
        setSignedIn(result !== 'signed_out');
      })
      .catch((error: unknown) => { if (alive) setLoadError(errorText(error)); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (slots) setSignedIn(true);
  }, [slots]);

  const bySlot = new Map((slots ?? []).map((item) => [item.slot, item]));
  const signed = signedIn;

  return (
    <div>
      {!signed && (
        <p className="text-sm text-amber mt-2.5">Sign in to cloud sync to save AI keys. Keys are kept on the server for your account.</p>
      )}
      {legacyPresent && (legacyResult === 'kept' || legacyResult === 'failed') && (
        <p className="text-sm text-amber mt-2.5">{LEGACY_MIGRATION_TEXT[legacyResult]}</p>
      )}
      {loadError && <p className="text-sm text-amber mt-2.5">{loadError}</p>}
      {Array.from({ length: AI_SLOT_COUNT }, (_, index) => index + 1).map((slot) => (
        <SlotRow key={slot} slot={slot} saved={bySlot.get(slot)} signedIn={signed} />
      ))}
      <div className="mt-2.5 text-xs text-muted">
        <a className="btn" href={GROQ_CONSOLE} target="_blank" rel="noreferrer">Get a key</a>
      </div>
    </div>
  );
}

export default AiKeySlots;
