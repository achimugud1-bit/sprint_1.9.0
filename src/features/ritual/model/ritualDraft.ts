import type { RitualRow } from '../../../lib/db';

export type RitualFields = Omit<RitualRow, 'week' | 'updatedAt'>;
export type RitualDraft = { basedOn: number | null; edits: Partial<RitualFields> };

export function ritualFields(saved: RitualRow | undefined, counts: {
  touches: number; replies: number; hires: number; received: number;
}): RitualFields {
  return {
    touchesCount: saved?.touchesCount ?? counts.touches,
    repliesCount: saved?.repliesCount ?? counts.replies,
    hiresCount: saved?.hiresCount ?? counts.hires,
    receivedTotal: saved?.receivedTotal ?? counts.received,
    workedMost: saved?.workedMost ?? '',
    wastedMost: saved?.wastedMost ?? '',
    nextChannelMix: saved?.nextChannelMix ?? '',
  };
}

export function editRitualDraft<K extends keyof RitualFields>(
  draft: RitualDraft | undefined, savedValues: RitualFields, revision: number | null, field: K, value: RitualFields[K],
): RitualDraft | undefined {
  const edits = { ...draft?.edits };
  if (savedValues[field] === value) delete edits[field];
  else edits[field] = value;
  return Object.keys(edits).length ? { basedOn: draft ? draft.basedOn : revision, edits } : undefined;
}

export function ritualDraftConflicts(draft: RitualDraft | undefined, revision: number | null): boolean {
  return Boolean(draft && draft.basedOn !== revision);
}
