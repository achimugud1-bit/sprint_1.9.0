export const TYPING_TICK_MS = 50;

/** Two code points per 50ms tick (~40/sec); do not accelerate after a large chunk. */
export function nextLength(shown: number, text: string): number {
  let i = Math.min(shown, text.length);
  for (let step = 0; step < 2 && i < text.length; step++) {
    const code = text.codePointAt(i)!;
    i += code > 0xffff ? 2 : 1;
  }
  return i;
}
