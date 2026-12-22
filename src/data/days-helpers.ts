import type { Cat, Device, EvidenceSlot, Task } from './types';

export const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Build an evidence slot with the plan's naming convention. */
export const ev = (
  d: number, ti: number, ei: number,
  folder: string, slug: string, label: string,
  kind: 'img' | 'csv' | 'video' = 'img',
  optional = false,
): EvidenceSlot => ({
  id: `d${pad2(d)}-t${ti}-e${ei}`,
  label,
  accept: kind === 'csv' ? '.csv,.txt' : kind === 'video' ? 'video/*' : 'image/*',
  folder,
  slug,
  optional,
});

/** Build a task with the plan's id scheme. */
export const tk = (
  d: number, ti: number,
  device: Device, cat: Cat, minutes: number,
  title: string, detail: string,
  extra?: Partial<Task>,
): Task => ({
  id: `d${pad2(d)}-t${ti}`,
  title, detail, device, cat, minutes, ...extra,
});

export const GATE_FALLBACK = 'Outreach + portfolio.';
