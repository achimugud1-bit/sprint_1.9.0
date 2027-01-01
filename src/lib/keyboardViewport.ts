export interface ViewportReading { width: number; height: number; layoutHeight: number; editing: boolean }
export interface KeyboardState { width: number; height: number; open: boolean }

export function measureKeyboard(previous: KeyboardState | undefined, reading: ViewportReading): KeyboardState {
  const { width, height, layoutHeight, editing } = reading;
  const sameWidth = previous && Math.abs(previous.width - width) < 24;
  const visibleInset = layoutHeight - height;
  // A browser may resize only the visual viewport. Android adjustResize can shrink both.
  const baseline = sameWidth && (editing || previous.open) ? Math.max(previous.height, height) : layoutHeight;
  const open = width < 1024 && (editing || Boolean(sameWidth && previous.open))
    && Math.max(visibleInset, baseline - height) > 115;
  return { width, height: open ? baseline : Math.max(layoutHeight, height), open };
}
