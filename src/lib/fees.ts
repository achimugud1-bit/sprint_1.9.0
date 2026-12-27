import { FEES } from '../data/planConstants';

/** Platform fee → net math (Money log). */
export function feePctFor(platform: string): number {
  return FEES[platform] ?? 0;
}

export function netOf(gross: number, feePct: number): number {
  const n = gross * (1 - feePct / 100);
  return Math.round(n * 100) / 100;
}

export function sumReceivedNet(rows: { platform: string; gross: number; feePct: number; net: number; status: string }[]): number {
  const total = rows
    .filter((r) => r.status === 'received')
    .reduce((acc, r) => acc + (r.net || netOf(r.gross, r.feePct)), 0);
  return Math.round(total * 100) / 100;
}
