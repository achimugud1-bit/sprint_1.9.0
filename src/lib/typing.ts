/** How much of a streaming reply to show on the next tick. Pure, unit-tested. */
export function nextLength(shown: number, text: string): number {
  if (shown >= text.length) return text.length;
  // type faster when far behind, so it never lags long after the model finishes
  let n = Math.min(text.length, shown + Math.max(2, Math.ceil((text.length - shown) / 14)));
  const code = text.charCodeAt(n - 1);
  if (code >= 0xd800 && code <= 0xdbff) n += 1; // do not cut a character in half
  return Math.min(n, text.length);
}
